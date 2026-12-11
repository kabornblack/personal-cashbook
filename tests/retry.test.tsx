// @vitest-environment happy-dom
// What the app does when the network misbehaves, and when it is opened again.
// The server here is a stand-in, so that answers can be lost, held or refused at
// will; what the real database does with a repeated request is in
// requestIds.test.ts. Needs no database.
import { createClient } from '@supabase/supabase-js'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCache, outbox } from '../src/lib/device.ts'
import type { Draft } from '../src/lib/entry.ts'
import { formatMoney, isTransient, LedgerError, type LedgerClient } from '../src/lib/ledger/index.ts'
import { app } from './app.tsx'

// A wait here is for a state, not for a time: it ends the moment the state holds. What
// it waits on is real I/O (the app loading, the database answering), which on a busy
// machine takes longer than the 1 s default; that default made this suite flaky.
configure({ asyncUtilTimeout: 10_000 })
// Likewise a test's own ceiling: it exists to catch a hang, not to time the app.
vi.setConfig({ testTimeout: 60_000 })

const eur = (minor: bigint) => formatMoney(minor, 'EUR')
const USER = 'user-1'

type Mode = 'ok' | 'lose-answer' | 'down' | 'refuse' | 'mismatch'

function server() {
  const state = {
    /** How the next writes go; the last one repeats. */
    writes: ['ok'] as Mode[],
    reading: true,
    attempts: [] as Array<Record<string, unknown>>,
    entries: new Map<string, string>(),
    /** Every write that got through, in order. */
    sent: [] as Array<{ what: string; body: Record<string, unknown> }>,
  }
  const people = [
    ['tom', 'Tom', '2026-12-01', '1000'],
    ['ann', 'Ann', '2026-12-03', '-500'],
    ['bo', 'Bo', '2026-12-02', '0'],
    ['cy', 'Cy', '2026-11-01', '200'],
  ] as const
  const tables: Record<string, unknown[]> = {
    books: ['personal', 'fie'].map((kind) => ({
      id: kind,
      name: kind,
      kind,
      base_currency: 'EUR',
      fiscal_year_start_month: 1,
    })),
    accounts: ['personal', 'fie'].map((id) => ({ id: `default-${id}`, book_id: id })),
    categories: [{ id: 'sales', book_id: 'fie', name: 'Sales', direction: 'income' }],
    counterparties: people.map(([id, name, date, amount]) => ({
      id,
      book_id: 'personal',
      name,
      archived_at: null,
      entries: [
        {
          kind: 'lend',
          entry_date: date,
          created_at: `${date}T10:00:00+00:00`,
          description: `Lent to ${name}`,
          postings: [{ amount_minor: amount.replace('-', ''), currency: 'EUR' }],
        },
      ],
    })),
    v_counterparty_balances: people.map(([id, name, , amount]) => ({
      book_id: 'personal',
      counterparty_id: id,
      name,
      currency: 'EUR',
      balance_minor: amount,
    })),
    v_cashbook_year_summary: [],
  }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/rest/v1/', '')
    if (!path.startsWith('rpc/') && init?.method === 'POST') {
      if (state.writes[0] === 'down') throw new TypeError('network down')
      state.sent.push({ what: path, body: JSON.parse(String(init.body)) })
      return new Response(null, { status: 201 })
    }
    if (!path.startsWith('rpc/')) {
      if (!state.reading) throw new TypeError('network down')
      return json(tables[path] ?? [])
    }
    const args = JSON.parse(String(init?.body)) as Record<string, unknown>
    state.attempts.push(args)
    const mode = state.writes.length > 1 ? state.writes.shift()! : state.writes[0]!
    if (mode === 'down') throw new TypeError('network down')
    if (mode === 'refuse') return json({ code: 'P0001', message: 'That period is locked' }, 400)
    if (mode === 'mismatch') return json({ code: 'CB001', message: 'already used' }, 400)
    const id = String(args.p_request_id)
    if (!state.entries.has(id)) state.entries.set(id, JSON.stringify(args))
    state.sent.push({ what: path, body: args })
    if (mode === 'lose-answer') throw new TypeError('network down')
    return json(`entry-${id}`)
  }

  const client: LedgerClient = createClient('http://stand-in.local', 'key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  })
  return { state, client }
}

function open(client: LedgerClient, when?: Promise<unknown>) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={queries}>
      {app(client, USER, when)}
    </QueryClientProvider>,
  )
  return { person: userEvent.setup(), view, queries }
}

type Person = ReturnType<typeof userEvent.setup>

const slowly = { timeout: 8000 }
const saveButton = () => screen.getByTestId('save') as HTMLButtonElement
const chips = () => within(screen.getByRole('group', { name: 'Recent people' }))

/** Lend €50 to Tom from the Add screen: two digits, one chip, Save. */
async function lend(person: Person) {
  const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
  await person.click(pad.getByRole('button', { name: '5' }))
  await person.click(pad.getByRole('button', { name: '0' }))
  await person.click(chips().getByRole('button', { name: 'Tom' }))
  expect(saveButton().textContent).toBe(`Save — Tom owes you ${eur(6_000n)}`)
  await person.click(saveButton())
}

async function openAdd(client: LedgerClient) {
  window.location.hash = '#/add'
  const app = open(client)
  await screen.findByRole('group', { name: 'Recent people' })
  return app
}

const requestIds = (attempts: Array<Record<string, unknown>>) =>
  new Set(attempts.map((a) => a.p_request_id))

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  clearCache()
})

describe('which failures are worth another attempt', () => {
  it.each([undefined, '', '40001', '40P01', '08006', '57014', 'PGRST000', 'PGRST303'])(
    'retries %s',
    (code) => expect(isTransient(new LedgerError('x', code))).toBe(true),
  )
  it.each(['CB001', 'P0001', '23001', '23514', '22023', '42501', 'P0002'])('not %s', (code) =>
    expect(isTransient(new LedgerError('x', code))).toBe(false),
  )
})

describe('a save', () => {
  it('whose answer is lost is sent again with the same id, and recorded once', async () => {
    const { state, client } = server()
    state.writes = ['lose-answer', 'down', 'ok']
    const { person } = await openAdd(client)
    await lend(person)

    const waiting = await screen.findByText(/Not sent yet: Lent to Tom/)
    expect(waiting.textContent).toContain(eur(5_000n))
    expect(screen.queryByRole('alert')).toBeNull()

    await waitFor(() => expect(state.attempts).toHaveLength(3), slowly)
    await waitFor(() => expect(screen.queryByText(/Not sent yet/)).toBeNull(), slowly)
    expect(requestIds(state.attempts).size).toBe(1)
    expect(state.attempts[0]!.p_request_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(state.entries.size).toBe(1)
    expect(outbox(USER)).toEqual([])
  }, 20_000)

  it('waits its turn behind one not yet sent, so they arrive in order', async () => {
    const { state, client } = server()
    state.writes = ['down', 'down', 'ok']
    const { person } = await openAdd(client)
    await lend(person)
    await screen.findByText(/Not sent yet/)
    await person.click(await screen.findByRole('link', { name: 'Add entry' }))
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    await person.click(pad.getByRole('button', { name: '7' }))
    await person.click(chips().getByRole('button', { name: 'Tom' }))
    await person.click(saveButton())
    expect(await screen.findAllByText(/Not sent yet/)).toHaveLength(2)
    // The Add screen only counts them, so that Save stays in view.
    window.location.hash = '#/add'
    expect(await screen.findByText('2 not sent yet')).toBeTruthy()
    expect(screen.queryByText(/It is kept on this device/)).toBeNull()
    window.location.hash = '#/'

    await waitFor(() => expect(state.entries.size).toBe(2), slowly)
    const sent = state.attempts.map((a) => a.p_amount_minor)
    expect(sent).toEqual(['5000', '5000', '5000', '700'])
  }, 20_000)

  it('gets a new id for every tap, even with the same contents', async () => {
    const { state, client } = server()
    const { person } = await openAdd(client)
    await lend(person)
    await person.click(await screen.findByRole('link', { name: 'Add entry' }))
    await lend(person)
    await waitFor(() => expect(state.entries.size).toBe(2))
    expect(requestIds(state.attempts).size).toBe(2)
  })

  it('refused as already used for something else is never sent again', async () => {
    const { state, client } = server()
    state.writes = ['mismatch']
    const { person } = await openAdd(client)
    await lend(person)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('will not send it again')
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull()
    // Longer than the first retry would have taken.
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(state.attempts).toHaveLength(1)
    expect(outbox(USER)).toEqual([])
  }, 20_000)

  it('refused by the database is not retried, and says why', async () => {
    const { state, client } = server()
    state.writes = ['refuse']
    const { person } = await openAdd(client)
    await lend(person)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('That period is locked')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(state.attempts).toHaveLength(1)
    expect(outbox(USER)).toEqual([])
  })
})

describe('figures while a save is on its way', () => {
  // Reads work and would answer with what the server had before the save.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

  it('are not undone when Home opens and reads the year again', async () => {
    const { state, client } = server()
    const { person } = open(client)
    await screen.findByText(/In €0|In 0/)
    state.writes = ['down']
    await person.click(screen.getByRole('link', { name: 'Add entry' }))
    await person.click(screen.getByRole('button', { name: 'Business' }))
    await person.click(screen.getByRole('button', { name: 'I got paid' }))
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    await person.click(pad.getByRole('button', { name: '8' }))
    await person.click(saveButton())
    await screen.findByText(/Not sent yet/)
    await settle()
    expect(screen.getByTestId('business').textContent).toContain(`In ${eur(800n)}`)
  })

  it('are not undone when the app comes back to the front', async () => {
    const { state, client } = server()
    state.writes = ['down']
    const { person } = await openAdd(client)
    await lend(person)
    await screen.findByText(/Not sent yet/)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await settle()
    focusManager.setFocused(undefined)
    expect(screen.getByTestId('person-Tom').textContent).toContain(eur(6_000n))
  })
})

describe('opening the app again', () => {
  it('can save at once from what the device remembers, and sends it later', async () => {
    const { state, client } = server()
    // One visit with a connection fills the cache.
    const first = open(client)
    await screen.findByTestId('person-Tom')
    first.view.unmount()
    first.queries.clear()

    // Then the app is opened with no connection at all.
    state.reading = false
    state.writes = ['down']
    window.location.hash = '#/add'
    const second = open(client)
    // No waiting: the people and the keypad are there on the first render.
    expect(chips().getByRole('button', { name: 'Tom' })).toBeTruthy()
    await lend(second.person)
    await screen.findByText(/Not sent yet: Lent to Tom/)
    const [kept] = outbox(USER)
    expect((kept as Draft).amountMinor).toBe(5_000n)

    // Closed before it got through, and opened again with a connection.
    second.view.unmount()
    second.queries.clear()
    state.reading = true
    state.writes = ['ok']
    const before = state.attempts.length
    open(client)
    await waitFor(() => expect(outbox(USER)).toEqual([]), slowly)
    expect(state.attempts[before]!.p_request_id).toBe(kept!.requestId)
    expect(state.entries.size).toBe(1)
  }, 20_000)
})

describe('"They paid me" when nothing is owed', () => {
  it('is a borrow, and says so in words', async () => {
    const { client } = server()
    const { person } = await openAdd(client)
    await person.click(screen.getByRole('button', { name: 'They paid me' }))
    await person.click(chips().getByRole('button', { name: 'Bo' }))
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    await person.click(pad.getByRole('button', { name: '5' }))
    expect(screen.getByText(`You will owe Bo ${eur(500n)}`)).toBeTruthy()
  })
})

describe('recent people', () => {
  it('are one tap away, most recently dealt with first', async () => {
    const { client } = server()
    const { person } = await openAdd(client)
    const names = () => chips().getAllByRole('button').map((b) => b.textContent)
    expect(names()).toEqual(['Ann', 'Bo', 'Tom', 'Other'])

    // Someone further back is chosen from the list, and then stays in view.
    await person.click(screen.getByRole('button', { name: 'Someone else' }))
    await person.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Cy/ }))
    expect(names()).toEqual(['Cy', 'Ann', 'Bo', 'Other'])
    expect(chips().getByRole('button', { name: 'Cy' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Home', () => {
  it('counts open balances both ways and always offers earlier debts', async () => {
    const { client } = server()
    open(client)
    expect((await screen.findByTestId('open-people')).textContent).toBe(
      '3 people have an open balance, either way',
    )
    const link = screen.getByRole('link', { name: 'Add earlier debt' })
    expect(link.getAttribute('href')).toBe('#/opening')
  })
})

describe('taps before the rest of the app has loaded', () => {
  /** One visit to fill the cache, then Add opened with the rest held back. */
  async function early() {
    const { state, client } = server()
    const first = open(client)
    await screen.findByTestId('person-Tom')
    first.view.unmount()
    first.queries.clear()

    let arrive!: () => void
    const held = new Promise<void>((resolve) => (arrive = resolve))
    window.location.hash = '#/add'
    const app_ = open(client, held)
    return { state, client, arrive, ...app_ }
  }

  it('are kept, shown as kept, and sent once when it arrives', async () => {
    const { state, person, arrive } = await early()
    await lend(person)

    // Nothing behind the first paint exists yet.
    expect(
      await screen.findByText(/Kept on this device, not sent yet: Lent to Tom/),
    ).toBeTruthy()
    expect(state.attempts).toHaveLength(0)
    const [kept] = outbox(USER)

    state.writes = ['down']
    arrive()
    // Once in the figures, as any save is; not left out and not counted twice.
    await waitFor(() =>
      expect(screen.getByTestId('person-Tom').textContent).toContain(eur(6_000n)),
    )
    state.writes = ['ok']
    await waitFor(() => expect(outbox(USER)).toEqual([]), slowly)
    expect(requestIds(state.attempts)).toEqual(new Set([kept!.requestId]))
    expect(state.entries.size).toBe(1)
  }, 20_000)

  it('survive the app being closed before it ever arrives', async () => {
    const { state, client, person, view, queries } = await early()
    await lend(person)
    view.unmount()
    queries.clear()
    expect(outbox(USER)).toHaveLength(1)
    open(client)
    await waitFor(() => expect(state.entries.size).toBe(1), slowly)
  }, 20_000)

  it('stay on the screen when it arrives half way through typing', async () => {
    const { person, arrive } = await early()
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    const five = pad.getByRole('button', { name: '5' })
    await person.click(five)
    arrive()
    await new Promise((resolve) => setTimeout(resolve, 300))
    // The very same button: the screen was not rebuilt under the finger.
    expect(pad.getByRole('button', { name: '5' })).toBe(five)
    expect(five.isConnected).toBe(true)
    await person.click(pad.getByRole('button', { name: '0' }))
    await person.click(chips().getByRole('button', { name: 'Tom' }))
    expect(saveButton().textContent).toBe(`Save — Tom owes you ${eur(6_000n)}`)
  })

  it('include adding a person, who is sent before the loan to them', async () => {
    const { state, person, arrive } = await early()
    await person.click(screen.getByRole('button', { name: '5' }))
    await person.click(screen.getByRole('button', { name: 'Someone else' }))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.click(sheet.getByRole('button', { name: 'Add “Mart”' }))
    await person.click(saveButton())

    arrive()
    await waitFor(() => expect(outbox(USER)).toEqual([]), slowly)
    expect(state.sent.map((s) => s.what)).toEqual(['counterparties', 'rpc/record_payment'])
    expect(state.sent[1]!.body.p_counterparty_id).toBe(state.sent[0]!.body.id)
  }, 20_000)
})

describe('which way the money moved', () => {
  /** Opens Add, types 5, picks the person, taps the direction, saves. */
  async function pay(client: LedgerClient, direction: string, who: string) {
    const { person } = await openAdd(client)
    await person.click(screen.getByRole('button', { name: direction }))
    await person.click(within(screen.getByRole('group', { name: 'Amount keypad' })).getByRole('button', { name: '5' }))
    await person.click(chips().getByRole('button', { name: who }))
    await person.click(saveButton())
  }

  it('is all that is sent, so a stale balance cannot make it fail', async () => {
    // The screen believes Tom owes €10 and predicts a repayment; Bo owes nothing and
    // it predicts a borrowing. Either way the server is told only the direction.
    const { state, client } = server()
    await pay(client, 'They paid me', 'Tom')
    await waitFor(() => expect(state.sent.map((s) => s.what)).toEqual(['rpc/record_payment']))
    expect(state.sent[0]!.body).toMatchObject({
      p_direction: 'from_them',
      p_counterparty_id: 'tom',
      p_amount_minor: '500',
    })
    expect(state.sent[0]!.body).not.toHaveProperty('p_description')
  })

  it('says to_them for "I paid them", whoever owes whom', async () => {
    const { state, client } = server()
    await pay(client, 'I paid them', 'Ann')
    await waitFor(() => expect(state.sent.map((s) => s.what)).toEqual(['rpc/record_payment']))
    expect(state.sent[0]!.body).toMatchObject({ p_direction: 'to_them', p_counterparty_id: 'ann' })
  })
})

describe('an earlier debt for a new person', () => {
  it('is sent as one unit, and listed until the server has it', async () => {
    const { state, client } = server()
    window.location.hash = '#/opening'
    const { person } = open(client)
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByRole('button', { name: '5' }))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.click(sheet.getByRole('button', { name: 'Add “Mart”' }))
    // Nothing has been sent for a name alone.
    expect(state.sent).toEqual([])
    await person.click(saveButton())
    await waitFor(() => expect(outbox(USER)).toEqual([]), slowly)
    expect(state.sent.map((s) => s.what)).toEqual(['rpc/record_opening_balance_for_new_person'])
    expect(state.sent[0]!.body).toMatchObject({
      p_person_name: 'Mart',
      p_direction: 'owed_to_you',
      p_amount_minor: '500',
    })
    expect(state.sent[0]!.body.p_person_id).toBeTruthy()
  }, 20_000)

  it('leaves no one listed when the debt is refused', async () => {
    const { state, client } = server()
    state.writes = ['refuse']
    window.location.hash = '#/opening'
    const { person, queries } = open(client)
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByRole('button', { name: '5' }))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.click(sheet.getByRole('button', { name: 'Add “Mart”' }))
    await person.click(saveButton())
    await waitFor(() => expect(outbox(USER)).toEqual([]), slowly)
    await waitFor(() =>
      expect(
        (queries.getQueryData<Array<{ name: string }>>(['people']) ?? []).some((p) => p.name === 'Mart'),
      ).toBe(false),
    )
    expect(state.sent).toEqual([])
  }, 20_000)
})
