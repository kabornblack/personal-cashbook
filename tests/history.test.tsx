// @vitest-environment happy-dom
// The pages where recorded data becomes visible, and where a mistake is fixed:
// a person's statement, the business book, and an entry's own page with Edit and
// Delete. Against the local database, driven as a person would drive it.
import { randomUUID } from 'node:crypto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isoDate } from '../src/lib/dates.ts'
import {
  addPerson,
  formatMoney,
  recordMoneyIn,
  recordMoneyOut,
  recordPayment,
} from '../src/lib/ledger/index.ts'
import { fetchSetup } from '../src/lib/reports.ts'
import { app } from './app.tsx'
import { admin, createUser, must, pool, type User } from './helpers.ts'

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 60_000 })

const eur = (minor: bigint) => formatMoney(minor, 'EUR')
const today = isoDate()
const year = new Date().getFullYear()

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(cleanup)
afterAll(() => pool.end())

async function seed(user: User) {
  const setup = await fetchSetup(user.client)
  const personal = setup.books.find((b) => b.kind === 'personal')!
  const fie = setup.books.find((b) => b.kind === 'fie')!
  const person = async (name: string) => {
    const id = randomUUID()
    await addPerson(user.client, { id, bookId: personal.id, name })
    return id
  }
  const pay = (
    personId: string,
    direction: 'to_them' | 'from_them',
    minor: bigint,
    date = today,
  ) =>
    recordPayment(user.client, {
      bookId: personal.id,
      direction,
      amountMinor: minor,
      currency: 'EUR',
      date,
      counterpartyId: personId,
      accountId: setup.defaultAccounts[personal.id]!,
      requestId: randomUUID(),
    })
  const business = (kind: 'in' | 'out', minor: bigint, category: string) =>
    (kind === 'in' ? recordMoneyIn : recordMoneyOut)(user.client, {
      bookId: fie.id,
      amountMinor: minor,
      currency: 'EUR',
      date: today,
      description: category,
      categoryId: setup.categories.find((c) => c.bookId === fie.id && c.name === category)!.id,
      accountId: setup.defaultAccounts[fie.id]!,
      requestId: randomUUID(),
    })
  return { setup, personal, fie, person, pay, business }
}

function mount(user: User, hash: string) {
  window.location.hash = hash
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queries}>{app(user.client, user.id)}</QueryClientProvider>)
  return userEvent.setup()
}

/** The link inside an entry's row: that is what a finger taps. */
const row = async (number: string) =>
  within(await screen.findByTestId(`entry-${number}`)).getByRole('link')

const entries = async (user: User) =>
  must(
    await user.client
      .from('entries')
      .select('id, entry_number, kind, description, entry_date, note, reverses, reversed_by, replaces')
      .order('entry_number'),
  )

describe('a person’s page', () => {
  it('says where things stand in words, and lists the statement newest first', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 50_000n, '2026-03-01')
    await s.pay(tom, 'from_them', 20_000n, '2026-03-02')

    mount(user, `#/person/${tom}`)
    expect((await screen.findByTestId('position')).textContent).toBe(`Tom owes you ${eur(30_000n)}`)
    expect(screen.getByRole('heading', { name: 'Tom' })).toBeTruthy()

    const second = await screen.findByTestId('entry-2')
    const first = screen.getByTestId('entry-1')
    // The server's own words, the entry number, the date and the running balance.
    expect(second.textContent).toContain('Tom paid you back')
    expect(second.textContent).toContain('entry 2')
    expect(second.textContent).toContain(eur(-20_000n))
    expect(second.textContent).toContain(`they owe you ${eur(30_000n)}`)
    expect(first.textContent).toContain('Lent to Tom')
    expect(first.textContent).toContain(`+${eur(50_000n)}`)
    expect(first.textContent).toContain(`they owe you ${eur(50_000n)}`)
    expect(second.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('has an empty state, and says "Settled" when nothing is owed', async () => {
    const user = await createUser()
    const s = await seed(user)
    const ann = await s.person('Ann')
    mount(user, `#/person/${ann}`)
    expect((await screen.findByTestId('position')).textContent).toBe('Settled')
    expect(await screen.findByText('Nothing recorded with Ann yet.')).toBeTruthy()
  })

  it('offers a reminder worded with the amount, and a payment for this person', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 12_000n)
    const person = mount(user, `#/person/${tom}`)

    await screen.findByText(`Tom owes you ${eur(12_000n)}`)
    await person.click(screen.getByText('Send a reminder'))
    const whatsapp = screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')!
    expect(whatsapp.startsWith('https://wa.me/?text=')).toBe(true)
    expect(decodeURIComponent(whatsapp)).toContain(`Tom, a friendly reminder that you owe me ${eur(12_000n)}`)
    expect(screen.getByRole('link', { name: 'Text message' }).getAttribute('href')).toMatch(/^sms:/)

    await person.click(screen.getByRole('link', { name: 'Record a payment' }))
    // Add, with Tom chosen and the Someone side: he owes you, so "They paid me".
    await screen.findByRole('button', { name: 'They paid me', pressed: true })
    expect(screen.getByRole('button', { name: 'Someone', pressed: true })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Tom', pressed: true })).toBeTruthy()
  })

  it('is reached by tapping the person on Home', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n)
    const person = mount(user, '')
    await person.click(await screen.findByRole('link', { name: /Tom/ }))
    expect(window.location.hash).toBe(`#/person/${tom}`)
    await screen.findByText(`Tom owes you ${eur(5_000n)}`)
  })
})

describe('fixing a mistake', () => {
  it('deleting keeps the entry in the history, marked, and puts the figures back', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 20_000n)
    const person = mount(user, `#/person/${tom}`)

    await person.click(await row('1'))
    await screen.findByTestId('description')
    expect(screen.getByTestId('description').textContent).toBe('Lent to Tom')
    await person.click(screen.getByRole('button', { name: 'Delete' }))
    await person.click(screen.getByRole('button', { name: 'Yes, delete it' }))

    // Back on the statement: settled, and both entries still there.
    await waitFor(() => expect(window.location.hash).toBe(`#/person/${tom}`))
    await waitFor(() => expect(screen.getByTestId('position').textContent).toBe('Settled'))
    const original = await screen.findByTestId('entry-1')
    const reversal = await screen.findByTestId('entry-2')
    expect(original.textContent).toContain('Cancelled by entry 2')
    expect(reversal.textContent).toContain('Cancels entry 1')

    // And its own page says it was deleted, rather than pretending it never was.
    await person.click(within(original).getByRole('link'))
    expect((await screen.findByRole('note')).textContent).toContain('This entry was deleted')
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  it('editing records a replacement beside the original, and says it was changed', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    // A fat-fingered €200 that should have been €20.
    await s.pay(tom, 'to_them', 20_000n)
    const person = mount(user, `#/person/${tom}`)

    await person.click(await row('1'))
    await person.click(await screen.findByRole('link', { name: 'Edit' }))
    await screen.findByRole('heading', { name: 'Edit entry' })
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    for (let i = 0; i < 6; i++) await person.click(pad.getByRole('button', { name: 'Delete' }))
    await person.click(pad.getByRole('button', { name: '2' }))
    await person.click(pad.getByRole('button', { name: '0' }))
    await person.click(screen.getByTestId('save'))

    await waitFor(() => expect(window.location.hash).toBe(`#/person/${tom}`))
    await waitFor(() =>
      expect(screen.getByTestId('position').textContent).toBe(`Tom owes you ${eur(2_000n)}`),
    )
    const rows = await entries(user)
    expect(rows.map((r) => [r.entry_number, r.kind])).toEqual([
      [1, 'lend'],
      [2, 'lend'],
      [3, 'lend'],
    ])
    expect(rows[1]!.reverses).toBe(rows[0]!.id)
    expect(rows[0]!.reversed_by).toBe(rows[1]!.id)
    expect(rows[2]!.replaces).toBe(rows[0]!.id)

    expect((await screen.findByTestId('entry-1')).textContent).toContain('Changed: now entry 3')
    expect((await screen.findByTestId('entry-3')).textContent).toContain('Replaces entry 1')
    await person.click(await row('1'))
    expect((await screen.findByRole('note')).textContent).toContain('This entry was changed')
  })

  it('does not offer a second correction of what was already corrected', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 1_000n)
    const person = mount(user, `#/person/${tom}`)
    await person.click(await row('1'))
    await person.click(await screen.findByRole('button', { name: 'Delete' }))
    await person.click(screen.getByRole('button', { name: 'Yes, delete it' }))
    await person.click(await row('2'))
    expect((await screen.findByRole('note')).textContent).toContain('This entry cancels')
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
  })

  it('respects a locked period: the cancellation is dated today and says why', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    const old = isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 10))
    await s.pay(tom, 'to_them', 4_000n, old)
    const lock = isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 2))
    must(await admin.from('books').update({ locked_through_date: lock }).eq('id', s.personal.id).select())

    const person = mount(user, `#/person/${tom}`)
    await person.click(await row('1'))
    expect((await screen.findByText(/period you locked/)).textContent).toContain('does not prove')
    await person.click(screen.getByRole('button', { name: 'Delete' }))
    await person.click(screen.getByRole('button', { name: 'Yes, delete it' }))
    await waitFor(() => expect(screen.getByTestId('position').textContent).toBe('Settled'))

    const [, reversal] = await entries(user)
    expect(reversal!.entry_date).toBe(today)
    expect(reversal!.note).toContain(`Original entry dated ${old}`)
  })
})

describe('the business book', () => {
  it('opens from Home, with the year, totals and every entry', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('in', 10_000n, 'Sales')
    await s.business('out', 2_000n, 'Fuel')
    const person = mount(user, '')

    await person.click(await screen.findByRole('link', { name: /Open the business book/ }))
    expect(window.location.hash).toBe('#/business')
    expect((await screen.findByTestId('year')).textContent).toBe(String(year))
    await waitFor(() =>
      expect(screen.getByTestId('business-totals').textContent).toContain(
        `In ${eur(10_000n)} · Out ${eur(2_000n)}`,
      ),
    )
    const sales = await screen.findByTestId('entry-1')
    expect(sales.textContent).toContain('Sales')
    expect(sales.textContent).toContain(`+${eur(10_000n)}`)
    const fuel = screen.getByTestId('entry-2')
    expect(fuel.textContent).toContain('Fuel')
    expect(fuel.textContent).toContain(eur(-2_000n))
    // Newest first.
    expect(fuel.compareDocumentPosition(sales) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('changes year, and says so when a year is empty', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('in', 10_000n, 'Sales')
    const person = mount(user, '#/business')
    await screen.findByTestId('entry-1')
    await person.click(screen.getByRole('link', { name: String(year - 1) }))
    expect((await screen.findByTestId('year')).textContent).toBe(String(year - 1))
    expect(await screen.findByText(`Nothing recorded in ${year - 1} yet.`)).toBeTruthy()
  })

  it('a business entry can be edited, and a mistake in it is shown honestly', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('out', 90_000n, 'Fuel')
    const person = mount(user, '#/business')
    await person.click(await row('1'))
    await person.click(await screen.findByRole('link', { name: 'Edit' }))
    await screen.findByRole('heading', { name: 'Edit entry' })
    const pad = within(screen.getByRole('group', { name: 'Amount keypad' }))
    for (let i = 0; i < 6; i++) await person.click(pad.getByRole('button', { name: 'Delete' }))
    await person.click(pad.getByRole('button', { name: '9' }))
    await person.click(screen.getByTestId('save'))
    await waitFor(() => expect(window.location.hash).toBe(`#/business/${year}`))
    await waitFor(() =>
      expect(screen.getByTestId('business-totals').textContent).toContain(`Out ${eur(900n)}`),
    )
    expect((await screen.findByTestId('entry-1')).textContent).toContain('Changed: now entry 3')
  })
})
