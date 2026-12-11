// @vitest-environment happy-dom
// The app driven as a person would drive it, against the local database: what
// each shape writes, what the screen shows before the server answers, and what
// happens when the write fails.
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { outbox } from '../src/lib/device.ts'
import { formatMoney } from '../src/lib/ledger/index.ts'
import { app } from './app.tsx'
import { createUser, must, pool, postingsOf, type User } from './helpers.ts'

// A wait here is for a state, not for a time: it ends the moment the state holds. What
// it waits on is real I/O (the app loading, the database answering), which on a busy
// machine takes longer than the 1 s default; that default made this suite flaky.
configure({ asyncUtilTimeout: 10_000 })
// Likewise a test's own ceiling: it exists to catch a hang, not to time the app.
vi.setConfig({ testTimeout: 60_000 })

type Gate = (url: string) => Promise<Response | null>

/** Lets a test see what a request carried. */
let keep: (init: RequestInit | undefined) => void = () => {}

/** A new account whose requests the test can hold back or break. */
async function newUser() {
  const control: { gate: Gate } = { gate: async () => null }
  const user = await createUser(async (input, init) => {
    keep(init)
    return (await control.gate(String(input))) ?? fetch(input, init)
  })
  return { user, control }
}

function mount(user: User) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={queries}>{app(user.client, user.id)}</QueryClientProvider>,
  )
  const close = () => {
    view.unmount()
    queries.clear()
  }
  return { person: userEvent.setup(), close }
}

const open = (user: User) => mount(user).person

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(cleanup)
afterAll(() => pool.end())

type Person = ReturnType<typeof userEvent.setup>

const eur = (minor: bigint) => formatMoney(minor, 'EUR')
/** What a screen reader hears for the figure inside a test id. */
const figure = (testId: string) =>
  screen.getByTestId(testId).querySelector('.sr-only')!.textContent
const saveButton = () => screen.getByTestId('save') as HTMLButtonElement

async function go(person: Person, link: string) {
  await person.click(await screen.findByRole('link', { name: link }))
}

async function keys(person: Person, typed: string) {
  const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
  for (const key of typed) {
    await person.click(pad.getByRole('button', { name: key === '.' ? 'Decimal point' : key }))
  }
}

const shape = (person: Person, name: string) =>
  person.click(screen.getByRole('button', { name, pressed: false }))

/** Switches between Personal and Business, if it is not already there. */
async function side(person: Person, name: 'Personal' | 'Business') {
  const button = screen.getByRole('button', { name })
  if (button.getAttribute('aria-pressed') !== 'true') await person.click(button)
}

/** Picks from the Who sheet, adding the person if they are new. */
async function who(person: Person, name: string) {
  await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
  await person.click(screen.getByTestId('second-row'))
  const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
  const known = sheet.queryByRole('button', { name: new RegExp(name) })
  if (known) {
    await person.click(known)
  } else {
    await person.type(sheet.getByLabelText('Name'), name)
    await person.click(sheet.getByRole('button', { name: `Add “${name}”` }))
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

/** Every entry the user has, oldest first, with its postings by account. */
async function ledger(user: User) {
  const accounts = must(
    await user.client.from('accounts').select('id, name, system_key, kind, book_id'),
  )
  const books = must(await user.client.from('books').select('id, kind'))
  const entries = must(
    await user.client.from('entries').select('*').order('created_at').order('entry_number'),
  )
  return Promise.all(
    entries.map(async (entry) => ({
      kind: entry.kind,
      description: entry.description,
      note: entry.note,
      book: books.find((b) => b.id === entry.book_id)!.kind,
      postings: (await postingsOf(user.client, entry.id)).map((p) => {
        const account = accounts.find((a) => a.id === p.accountId)!
        return [account.system_key ?? account.name, p.amount] as const
      }),
    })),
  )
}

const written = (user: User, count: number) =>
  waitFor(async () => {
    const entries = await ledger(user)
    expect(entries).toHaveLength(count)
    return entries
  })

describe('every shape, through the screen', () => {
  it('writes the right postings to the right book', async () => {
    const { user } = await newUser()
    const person = open(user)

    /** Opens Add, does `fill`, saves, and returns the newest entry. */
    async function add(count: number, expectedLabel: string, fill: () => Promise<void>) {
      await go(person, 'Add entry')
      await fill()
      await waitFor(() => expect(saveButton().textContent).toBe(expectedLabel))
      await person.click(saveButton())
      return (await written(user, count))[count - 1]!
    }

    // With no one chosen, the first choice ("I lent them") is selected when the screen opens.
    expect(
      await add(1, `Save — Tom owes you ${eur(50_000n)}`, async () => {
        expect(screen.getByRole('button', { name: 'I lent them', pressed: true })).toBeTruthy()
        await keys(person, '500')
        await who(person, 'Tom')
      }),
    ).toMatchObject({
      kind: 'lend',
      book: 'personal',
      description: 'Lent to Tom',
      postings: [['Tom', 50_000n], ['default', -50_000n]],
    })

    // Repaid goes whichever way the debt does: here, towards you.
    expect(
      await add(2, `Save — Tom owes you ${eur(30_000n)}`, async () => {
        await shape(person, 'They lent me')
        await keys(person, '200')
        await who(person, 'Tom')
        expect(screen.getByText(`This pays off ${eur(20_000n)} of what Tom owes you, leaving ${eur(30_000n)}`)).toBeTruthy()
      }),
    ).toMatchObject({
      kind: 'repayment_in',
      book: 'personal',
      postings: [['default', 20_000n], ['Tom', -20_000n]],
    })

    expect(
      await add(3, `Save — you owe Ann ${eur(1_250n)}`, async () => {
        await shape(person, 'They lent me')
        await keys(person, '12.5')
        await who(person, 'Ann')
        await person.click(screen.getByRole('button', { name: 'Add a note' }))
        await person.type(screen.getByPlaceholderText('Note'), 'for the van')
      }),
    ).toMatchObject({
      kind: 'borrow',
      book: 'personal',
      note: 'for the van',
      postings: [['default', 1_250n], ['Ann', -1_250n]],
    })

    // The same chip, the other direction, because now you are the debtor.
    expect(
      await add(4, `Save — you owe Ann ${eur(250n)}`, async () => {
        // Already selected: the side and choice used last are kept.
        await keys(person, '10')
        await who(person, 'Ann')
        expect(screen.getByText(`This pays off ${eur(1_000n)} of what you owe Ann, leaving ${eur(250n)}`)).toBeTruthy()
      }),
    ).toMatchObject({
      kind: 'repayment_out',
      postings: [['Ann', 1_000n], ['default', -1_000n]],
    })

    expect(
      await add(5, `Save — ${eur(8_000n)} in, Sales`, async () => {
        await side(person, 'Business')
        expect(screen.getByRole('button', { name: 'Income', pressed: true })).toBeTruthy()
        expect(
          screen.getByText(`Recorded as business income for ${new Date().getFullYear()}`),
        ).toBeTruthy()
        await keys(person, '80')
      }),
    ).toMatchObject({
      kind: 'money_in',
      book: 'fie',
      description: 'Sales',
      postings: [['default', 8_000n], ['Sales', -8_000n]],
    })

    expect(
      await add(6, `Save — ${eur(2_005n)} out, Materials`, async () => {
        await side(person, 'Business')
        await shape(person, 'Expenses')
        await keys(person, '20.05')
        await person.click(screen.getByTestId('second-row'))
        await person.click(screen.getByRole('button', { name: 'Materials' }))
      }),
    ).toMatchObject({
      kind: 'money_out',
      book: 'fie',
      postings: [['Materials', 2_005n], ['default', -2_005n]],
    })

    // Home shows what the six entries add up to.
    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(30_000n)))
    expect(figure('you-owe')).toBe(eur(250n))
    expect(screen.getByTestId('business').textContent).toContain(
      `In ${eur(8_000n)} · Out ${eur(2_005n)}`,
    )
    expect(figure('business')).toBe(eur(5_995n))
    expect(screen.getByTestId('person-Tom').textContent).toContain(`Paid you back ${eur(20_000n)}`)

    // The category used last is offered first.
    await go(person, 'Add entry')
    // It also opens on the side used last.
    expect(screen.getByRole('button', { name: 'Business', pressed: true })).toBeTruthy()
    await shape(person, 'Expenses')
    expect(screen.getByTestId('second-row').textContent).toContain('Materials')
  })

  it('cannot save without an amount or a person', async () => {
    const { user } = await newUser()
    const person = open(user)
    await go(person, 'Add entry')
    await waitFor(() => expect(saveButton().textContent).toBe('Enter an amount'))
    await keys(person, '5')
    expect(saveButton().textContent).toBe('Choose who')
    expect(saveButton().disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
    await who(person, 'Tom')
    expect(saveButton().textContent).toBe(`Save — Tom owes you ${eur(500n)}`)
    expect(screen.getByText(`Tom will owe you ${eur(500n)}`)).toBeTruthy()
    expect(await ledger(user)).toEqual([])
  })
})

describe('earlier debts', () => {
  it('are offered to a new account, move no money, and can follow one another', async () => {
    const { user } = await newUser()
    const person = open(user)
    await go(person, 'Record an earlier debt')

    await keys(person, '200')
    await who(person, 'Tom')
    await person.click(saveButton())
    await screen.findByText(`Recorded: Tom owes you ${eur(20_000n)}. Add another, or tap Done.`)

    await shape(person, 'I owe them')
    await keys(person, '45')
    await who(person, 'Ann')
    await person.click(saveButton())

    const entries = await written(user, 2)
    expect(entries.map((e) => [e.kind, e.book, e.postings])).toEqual([
      ['adjustment', 'personal', [['Tom', 20_000n], ['opening_balance', -20_000n]]],
      ['adjustment', 'personal', [['opening_balance', 4_500n], ['Ann', -4_500n]]],
    ])

    await go(person, 'Done')
    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(20_000n)))
    expect(figure('you-owe')).toBe(eur(4_500n))
    expect(screen.queryByRole('link', { name: 'Record an earlier debt' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Add earlier debt' })).toBeTruthy()
    expect(screen.getByTestId('open-people').textContent).toBe(
      '2 people have an open balance, either way',
    )
  })
})

describe('earlier debts need an amount', () => {
  it('create no one until the debt is saved with them', async () => {
    const { user } = await newUser()
    const person = open(user)
    await go(person, 'Record an earlier debt')
    await who(person, 'Tom')
    expect(saveButton().textContent).toBe('Enter an amount')
    expect(saveButton().disabled).toBe(true)
    await go(person, 'Cancel')
    await screen.findByRole('link', { name: 'Add entry' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(must(await user.client.from('counterparties').select('name'))).toEqual([])

    await go(person, 'Record an earlier debt')
    await who(person, 'Tom')
    await keys(person, '20')
    await person.click(saveButton())
    const [entry] = await written(user, 1)
    expect(entry).toMatchObject({ kind: 'adjustment' })
    expect(must(await user.client.from('counterparties').select('name')).map((p) => p.name)).toEqual(['Tom'])
  })
})

describe('saving', () => {
  /** Holds ledger writes until the test decides how they end. */
  function hold(control: { gate: Gate }) {
    let answer!: (response: Response | null) => void
    const held = new Promise<Response | null>((resolve) => (answer = resolve))
    control.gate = (url) => (url.includes('/rpc/record_') ? held : Promise.resolve(null))
    return { succeed: () => answer(null), fail: (response: Response) => answer(response) }
  }

  async function lend(person: Person, amount: string) {
    await go(person, 'Add entry')
    await keys(person, amount)
    await who(person, 'Tom')
    await person.click(saveButton())
  }

  it('shows the entry before the server has answered', async () => {
    const { user, control } = await newUser()
    const person = open(user)
    const write = hold(control)
    await lend(person, '50')

    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(5_000n)))
    expect(screen.getByTestId('person-Tom').textContent).toContain(`Lent ${eur(5_000n)} · Today`)
    expect(await ledger(user)).toEqual([])

    write.succeed()
    await written(user, 1)
    expect(figure('owed-to-you')).toBe(eur(5_000n))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('puts the figures back and says why when the database refuses', async () => {
    const { user, control } = await newUser()
    const person = open(user)
    await lend(person, '10')
    await written(user, 1)

    const write = hold(control)
    await lend(person, '50')
    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(6_000n)))

    write.fail(
      new Response(JSON.stringify({ code: 'P0001', message: 'That period is locked' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(`Not saved: Lent to Tom, ${eur(5_000n)}.`)
    expect(alert.textContent).toContain('That period is locked')
    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(1_000n)))
    expect(screen.getByTestId('person-Tom').textContent).toContain(`Lent ${eur(1_000n)}`)

    // Try again reopens the entry as it was typed.
    control.gate = async () => null
    await person.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(saveButton().textContent).toBe(`Save — Tom owes you ${eur(6_000n)}`),
    )
    await person.click(saveButton())
    await written(user, 2)
  })

  it('records once when the answer is lost after the database wrote', async () => {
    const { user, control } = await newUser()
    const person = open(user)
    let lose = true
    control.gate = async (url) => {
      if (!url.includes('/rpc/record_') || !lose) return null
      lose = false
      // The request reaches the database; only its answer goes missing.
      await fetch(url, sent!)
      throw new TypeError('network down')
    }
    let sent: RequestInit | undefined
    keep = (init) => (sent = init)
    await lend(person, '50')

    await screen.findByText(/Not sent yet: Lent to Tom/)
    await waitFor(() => expect(screen.queryByText(/Not sent yet/)).toBeNull(), { timeout: 8000 })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await ledger(user)).toHaveLength(1)
    await waitFor(() => expect(figure('owed-to-you')).toBe(eur(5_000n)))
  })

  it('records one entry for a double tap', async () => {
    const { user } = await newUser()
    const person = open(user)
    await go(person, 'Add entry')
    await keys(person, '5')
    await who(person, 'Tom')
    await person.dblClick(saveButton())
    await written(user, 1)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await ledger(user)).toHaveLength(1)
  })
})

describe('people on Home', () => {
  it('keeps a settled person listed', async () => {
    const { user } = await newUser()
    const person = open(user)
    await go(person, 'Add entry')
    await keys(person, '5')
    await who(person, 'Tom')
    await person.click(saveButton())
    await written(user, 1)
    await go(person, 'Add entry')
    await shape(person, 'They lent me')
    await keys(person, '5')
    await who(person, 'Tom')
    await waitFor(() => expect(saveButton().textContent).toBe('Save — you and Tom are square'))
    await person.click(saveButton())
    await written(user, 2)

    const row = await screen.findByTestId('person-Tom')
    await waitFor(() => expect(row.textContent).toContain('settled'))
  })
})

describe('the very first launch', () => {
  it('says what it is waiting for, lets the amount be typed, and then carries on', async () => {
    const { user, control } = await newUser()
    let release!: () => void
    const held = new Promise<null>((resolve) => {
      release = () => resolve(null)
    })
    control.gate = (url) => (url.includes('/rest/v1/') ? held : Promise.resolve(null))
    window.location.hash = '#/add'
    const person = open(user)

    await waitFor(() => expect(saveButton().textContent).toBe('Setting up your books…'))
    await keys(person, '5')
    // Not "Loading…": what is happening, in words.
    expect(saveButton().textContent).toBe('Setting up your books…')
    expect(screen.getByText(/Getting your books ready\. You can start typing/)).toBeTruthy()
    const who = screen.getByTestId('second-row') as HTMLButtonElement
    expect(who.disabled).toBe(true)
    expect(who.textContent).toContain('Getting ready…')

    release()
    await waitFor(() => expect(saveButton().textContent).toBe('Choose who'))
    expect((screen.getByTestId('second-row') as HTMLButtonElement).textContent).toContain(
      'Add someone',
    )
  })
})

describe('without a connection', () => {
  it('says so instead of loading for ever', async () => {
    const { user } = await newUser()
    onlineManager.setOnline(false)
    try {
      const person = open(user)
      await screen.findByText(/No connection\. Your figures will load/)
      await go(person, 'Add entry')
      expect(saveButton().textContent).toBe('Connect once to get started')
      expect(screen.getByText(/needs a connection the first time/)).toBeTruthy()
      expect(saveButton().disabled).toBe(true)
    } finally {
      onlineManager.setOnline(true)
    }
    // And it recovers by itself.
    await waitFor(() => expect(saveButton().textContent).toBe('Enter an amount'))
  })

  it('says so when the app is opened without one', async () => {
    const { user, control } = await newUser()
    control.gate = async () => {
      throw new TypeError('network down')
    }
    // As on a cold start: the browser knows, and no event has fired.
    const flag = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      open(user)
      await screen.findByText(/No connection\. Your figures will load/)
    } finally {
      flag.mockRestore()
    }
  })
})

describe('a new person without a connection', () => {
  /** A returning user, then no connection; `sent` lists the writes that got out. */
  async function returning(known: string[] = []) {
    const { user, control } = await newUser()
    if (known.length > 0) {
      const book = must(await user.client.from('books').select('id').eq('kind', 'personal').single())
      for (const name of known) {
        must(await user.client.from('counterparties').insert({ book_id: book.id, name }).select('id'))
      }
    }
    const first = mount(user)
    // One visit with a connection fills what the device remembers.
    await screen.findAllByRole('link', { name: /earlier debt/ })
    first.close()

    const sent: string[] = []
    let method = 'GET'
    keep = (init) => (method = init?.method ?? 'GET')
    const note = (url: string) => {
      const path = new URL(url).pathname.replace('/rest/v1/', '')
      if (method === 'POST') sent.push(path)
    }
    const offline = () => {
      control.gate = async () => {
        throw new TypeError('network down')
      }
    }
    const online = () => {
      control.gate = async (url) => {
        note(url)
        return null
      }
    }
    return { user, control, sent, offline, online }
  }

  // Straight from the database, which the test's own client cannot reach offline.
  const storedPeople = async (user: User) =>
    (
      await pool.query<{ id: string; name: string }>(
        `select c.id, c.name from counterparties c join books b on b.id = c.book_id
          where b.owner_id = $1`,
        [user.id],
      )
    ).rows

  async function lendToNew(person: Person, name: string) {
    await keys(person, '50')
    await who(person, name)
    await waitFor(() =>
      expect(saveButton().textContent).toBe(`Save — ${name} owes you ${eur(5_000n)}`),
    )
    await person.click(saveButton())
  }

  const queued = (user: User) =>
    outbox(user.id).map((item) => ('kind' in item ? 'person' : item.shape))

  it('is added and lent to, then both arrive once, the person first', async () => {
    const { user, sent, offline, online } = await returning()
    offline()
    window.location.hash = '#/add'
    const second = mount(user)
    await lendToNew(second.person, 'Mart')

    // Saved here, in order, and nowhere else.
    await screen.findByText(/Not sent yet: Lent to Mart/)
    await waitFor(() => expect(screen.getByTestId('person-Mart').textContent).toContain(eur(5_000n)))
    expect(queued(user)).toEqual(['person', 'lent'])
    expect(screen.queryByText(/new person Mart/)).toBeNull()
    expect(await storedPeople(user)).toEqual([])

    // The app is closed and opened again, still without a connection: the new
    // person is still there to be chosen.
    second.close()
    window.location.hash = '#/add'
    const third = mount(user)
    await third.person.click(screen.getByTestId('second-row'))
    expect(
      within(screen.getByRole('dialog', { name: 'Who?' })).getByRole('button', { name: /Mart/ }),
    ).toBeTruthy()
    expect(queued(user)).toEqual(['person', 'lent'])

    online()
    await waitFor(() => expect(outbox(user.id)).toEqual([]), { timeout: 15_000 })
    expect(sent).toEqual(['counterparties', 'rpc/record_payment'])
    const [mart, ...others] = await storedPeople(user)
    expect(others).toEqual([])
    expect(mart!.name).toBe('Mart')
    expect(await ledger(user)).toMatchObject([
      { kind: 'lend', postings: [['Mart', 5_000n], ['default', -5_000n]] },
    ])
  }, 30_000)

  it('is added once when the answer to adding them is lost', async () => {
    const { user, control, offline } = await returning()
    offline()
    window.location.hash = '#/add'
    const app_ = mount(user)
    await lendToNew(app_.person, 'Mart')
    await screen.findByText(/Not sent yet/)

    // The connection returns, but the first answer about the person goes missing
    // after the database has written them.
    let init: RequestInit | undefined
    keep = (next) => (init = next)
    let lose = true
    control.gate = async (url) => {
      if (!lose || init?.method !== 'POST' || !url.includes('/counterparties')) return null
      lose = false
      await fetch(url, init)
      throw new TypeError('network down')
    }
    await waitFor(() => expect(outbox(user.id)).toEqual([]), { timeout: 25_000 })
    expect(lose).toBe(false)
    expect(await storedPeople(user)).toHaveLength(1)
    expect(await ledger(user)).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  }, 40_000)

  /** The device knows a Mart; offline, a second Mart is typed in. */
  async function typeAnotherMart() {
    const { user, offline, online } = await returning(['Mart'])
    offline()
    window.location.hash = '#/add'
    const app_ = mount(user)
    await keys(app_.person, '50')
    await app_.person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await app_.person.type(sheet.getByLabelText('Name'), 'mart')
    await app_.person.click(sheet.getByRole('button', { name: 'Add “mart”' }))
    // From the cached people alone: the question, not a merge and not a second Mart.
    const asked = within(await screen.findByRole('group', { name: 'Same person?' }))
    expect(asked.getByText(/Is this the same person/)).toBeTruthy()
    expect(queued(user)).toEqual([])
    return { user, online, sheet, asked, person: app_.person }
  }

  it('is asked about when the name is one already known, and "yes" adds no one', async () => {
    const { user, online, asked, person } = await typeAnotherMart()
    await person.click(asked.getByRole('button', { name: /^Yes, Mart/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(saveButton().textContent).toBe(`Save — Mart owes you ${eur(5_000n)}`))
    await person.click(saveButton())
    expect(queued(user)).toEqual(['lent'])

    online()
    await waitFor(() => expect(outbox(user.id)).toEqual([]), { timeout: 25_000 })
    expect(await storedPeople(user)).toHaveLength(1)
    expect(await ledger(user)).toMatchObject([
      { kind: 'lend', postings: [['Mart', 5_000n], ['default', -5_000n]] },
    ])
  }, 40_000)

  it('is asked about when the name is one already known, and "no" makes a second person', async () => {
    const { user, online, asked, person } = await typeAnotherMart()
    await person.click(asked.getByRole('button', { name: 'No, a different mart' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(saveButton().textContent).toBe(`Save — mart owes you ${eur(5_000n)}`))
    await person.click(saveButton())
    expect(queued(user)).toEqual(['person', 'lent'])

    online()
    await waitFor(() => expect(outbox(user.id)).toEqual([]), { timeout: 25_000 })
    const people = await storedPeople(user)
    expect(people.map((p) => p.name).sort()).toEqual(['Mart', 'mart'])
    // The loan went to the new one, and the old Mart's ledger is untouched.
    const loans = (
      await pool.query<{ counterparty_id: string }>(
        'select counterparty_id from entries e join books b on b.id = e.book_id where b.owner_id = $1',
        [user.id],
      )
    ).rows
    expect(loans).toEqual([{ counterparty_id: people.find((p) => p.name === 'mart')!.id }])
    expect(screen.queryByRole('alert')).toBeNull()
  }, 40_000)

  it('tells two people of one name apart by what they owe', async () => {
    const { user } = await returning(['Mart', 'Mart'])
    const { client } = user
    const [first] = must(await client.from('counterparties').select('id').order('created_at'))
    const book = must(await client.from('books').select('id').eq('kind', 'personal').single()).id
    const account = must(
      await client.from('accounts').select('id').eq('book_id', book).eq('system_key', 'default').single(),
    ).id
    must(
      await client.rpc('record_lend', {
        p_book_id: book,
        p_amount_minor: 2_500,
        p_currency: 'EUR',
        p_entry_date: '2026-12-01',
        p_description: 'Lent to Mart',
        p_counterparty_id: first!.id,
        p_account_id: account,
      }),
    )
    window.location.hash = '#/add'
    mount(user)
    const chips = within(await screen.findByRole('group', { name: 'Recent people' }))
    expect(chips.getAllByRole('button').map((b) => b.textContent)).toEqual([
      `Martowes you ${eur(2_500n)}`,
      'Other',
    ])
  }, 30_000)
})
