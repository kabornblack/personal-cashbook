// @vitest-environment happy-dom
// The year: closing figures, the export, and the lock; and phone numbers. Against
// the local database.
import { randomUUID } from 'node:crypto'
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchYearExport } from '../src/lib/history.ts'
import {
  addPerson,
  formatMoney,
  recordOpeningBalance,
  recordWriteOff,
  reverseEntry,
} from '../src/lib/ledger/index.ts'
import { fetchYearSummaries } from '../src/lib/reports.ts'
import { csvOf } from '../src/lib/exporting.ts'
import { mount, seed, today, year } from './fixtures.tsx'
import { admin, createUser, must, pool } from './helpers.ts'

// The file is handed to the browser; here it is caught instead.
const downloads: Array<{ name: string; data: unknown; type: string }> = []
vi.mock('../src/lib/download.ts', () => ({
  download: (name: string, data: unknown, type: string) => downloads.push({ name, data, type }),
}))

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 60_000 })

const eur = (minor: bigint) => formatMoney(minor, 'EUR')
const lastYear = year - 1

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
  downloads.length = 0
})
afterEach(cleanup)
afterAll(() => pool.end())

describe('the year', () => {
  it('shows the closing figures, and opens from the Business card', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('in', 10_000n, 'Sales')
    await s.business('out', 2_500n, 'Fuel')
    const person = mount(user, '')

    await person.click(await screen.findByRole('link', { name: /Open the year/ }))
    expect(window.location.hash).toBe(`#/year/${year}`)
    const closing = await screen.findByTestId('closing')
    await waitFor(() => expect(closing.textContent).toContain(eur(10_000n)))
    expect(closing.textContent).toContain(eur(2_500n))
    expect(closing.textContent).toContain(eur(7_500n))
    expect(screen.getByText(/No prior-year adjustments are included/)).toBeTruthy()
  })

  it('shows prior-year adjustments separately, and leaves last year as it was', async () => {
    const user = await createUser()
    const s = await seed(user)
    const id = await s.business('in', 30_000n, 'Sales', `${lastYear}-06-01`)
    must(
      await admin
        .from('books')
        .update({ locked_through_date: `${lastYear}-12-31` })
        .eq('id', s.fie.id)
        .select(),
    )
    // Deleting it now is dated today, in this year, and says it corrects last year.
    await reverseEntry(user.client, id)

    mount(user, `#/year/${year}`)
    expect((await screen.findByTestId('prior')).textContent).toContain(
      `Includes ${eur(-30_000n)} of prior-year adjustments`,
    )
    expect(screen.getByTestId('closing').textContent).toContain(eur(-30_000n))

    // Last year still says what it said: the original entry, untouched.
    cleanup()
    mount(user, `#/year/${lastYear}`)
    await waitFor(() => expect(screen.getByTestId('closing').textContent).toContain(eur(30_000n)))
    expect(screen.queryByTestId('prior')).toBeNull()
  })

  it('exports every numbered entry, and the net column is the year’s net', async () => {
    const user = await createUser()
    const s = await seed(user)
    const customer = randomUUID()
    await addPerson(user.client, { id: customer, bookId: s.fie.id, name: 'Customer' })
    const common = {
      bookId: s.fie.id,
      currency: 'EUR',
      date: today,
      counterpartyId: customer,
    }
    await recordOpeningBalance(user.client, {
      ...common,
      amountMinor: 20_000n,
      description: 'Earlier debt from Customer',
      direction: 'owed_to_you',
    })
    await recordWriteOff(user.client, {
      ...common,
      amountMinor: 5_000n,
      description: 'Written off',
    })
    await s.business('in', 10_000n, 'Sales')
    const mistake = await s.business('out', 90_000n, 'Fuel')
    await reverseEntry(user.client, mistake)

    const rows = await fetchYearExport(user.client, s.fie, year)
    // Every entry, in order, with no gap: opening balance, write-off, two
    // business entries and the cancellation.
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3, 4, 5])
    expect(rows.map((r) => r.kind)).toEqual([
      'Opening balance',
      'Written off',
      'Money in',
      'Money out',
      'Money out',
    ])
    expect(rows[3]!.status).toBe('Cancelled by entry 5')
    expect(rows[4]!.status).toBe('Cancels entry 4')
    expect(rows[0]).toMatchObject({ debitAccount: 'Customer', creditAccount: 'Opening balance', amountMinor: 20_000n })

    const [summary] = await fetchYearSummaries(user.client, s.fie.id, year)
    const net = rows.reduce((sum, r) => sum + r.netEffectMinor, 0n)
    expect(net).toBe(summary!.netMinor)
    expect(net).toBe(10_000n)
    expect(csvOf(rows).split('\r\n').filter(Boolean)).toHaveLength(6)
  })

  it('names an entry cancelled from outside the year', async () => {
    const user = await createUser()
    const s = await seed(user)
    const id = await s.business('in', 1_000n, 'Sales', `${lastYear}-03-01`)
    must(
      await admin
        .from('books')
        .update({ locked_through_date: `${lastYear}-12-31` })
        .eq('id', s.fie.id)
        .select(),
    )
    await reverseEntry(user.client, id)
    const [row] = await fetchYearExport(user.client, s.fie, lastYear)
    expect(row!.status).toBe(`Cancelled by entry 2 (dated ${today})`)
  })

  it('downloads a CSV and a PDF', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('in', 10_000n, 'Sales')
    const person = mount(user, `#/year/${year}`)

    await person.click(await screen.findByRole('button', { name: 'Download CSV' }))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toMatchObject({ name: `cashbook-${year}.csv`, type: 'text/csv;charset=utf-8' })
    expect(String(downloads[0]!.data)).toContain('Sales')

    await person.click(screen.getByRole('button', { name: 'Download PDF' }))
    await waitFor(() => expect(downloads).toHaveLength(2))
    expect(downloads[1]).toMatchObject({ name: `cashbook-${year}.pdf`, type: 'application/pdf' })
    const pdf = downloads[1]!.data as Uint8Array
    expect(String.fromCharCode(...pdf.slice(0, 8))).toBe('%PDF-1.4')
  })
})

describe('locking the year', () => {
  it('is offered only after an export, and then sets the lock', async () => {
    const user = await createUser()
    const s = await seed(user)
    await s.business('in', 10_000n, 'Sales', `${lastYear}-03-01`)
    const person = mount(user, `#/year/${lastYear}`)

    await screen.findByText(/Download a copy first/)
    expect(screen.queryByRole('button', { name: `Lock ${lastYear}` })).toBeNull()

    await person.click(screen.getByRole('button', { name: 'Download CSV' }))
    await person.click(await screen.findByRole('button', { name: `Lock ${lastYear}` }))
    // What it does, in plain words, was on the screen before the button was pressed.
    await screen.findByText(/locked through/)
    const [book] = must(await user.client.from('books').select('locked_through_date').eq('id', s.fie.id))
    expect(book!.locked_through_date).toBe(`${lastYear}-12-31`)
  })

  it('says what the lock does, and that it is not proof', async () => {
    const user = await createUser()
    await seed(user)
    const person = mount(user, `#/year/${lastYear}`)
    await person.click(await screen.findByRole('button', { name: 'Download CSV' }))
    await screen.findByText(/You have made/)
    const section = within(screen.getByRole('region', { name: 'Lock this year' }))
    expect(section.getByText(/recorded in the current year,\s+dated today/)).toBeTruthy()
    expect(section.getByText(/does not prove that your records are unchanged/)).toBeTruthy()
  })

  it('cannot lock a year that has not ended, and can remove a lock', async () => {
    const user = await createUser()
    const s = await seed(user)
    const person = mount(user, `#/year/${year}`)
    await screen.findByText(new RegExp(`${year} has not ended yet`))
    expect(screen.queryByRole('button', { name: new RegExp(`Lock ${year}`) })).toBeNull()

    cleanup()
    must(
      await admin
        .from('books')
        .update({ locked_through_date: `${lastYear}-12-31` })
        .eq('id', s.fie.id)
        .select(),
    )
    const again = mount(user, `#/year/${lastYear}`)
    await screen.findByText(/The business book is locked through/)
    await again.click(screen.getByRole('button', { name: 'Remove the lock' }))
    // A deliberate second step, which says what removing it allows.
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove the lock' }))
    expect(confirm.getByText(/can be added, changed or deleted again/)).toBeTruthy()
    expect(confirm.getByText(/differ from the CSV or PDF you already exported/)).toBeTruthy()
    {
      const [still] = must(await user.client.from('books').select('locked_through_date').eq('id', s.fie.id))
      expect(still!.locked_through_date).toBe(`${lastYear}-12-31`)
    }
    // Keeping it changes nothing.
    await again.click(confirm.getByRole('button', { name: 'Keep the lock' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await again.click(screen.getByRole('button', { name: 'Remove the lock' }))
    await again.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove the lock anyway' }),
    )
    await screen.findByText(/Download a copy first/)
    const [book] = must(await user.client.from('books').select('locked_through_date').eq('id', s.fie.id))
    expect(book!.locked_through_date).toBeNull()
    void person
  })
})

describe('phone numbers', () => {
  it('can be added to a person, and make the reminder open that conversation', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 12_000n)
    const person = mount(user, `#/person/${tom}`)

    await person.click(await screen.findByRole('button', { name: 'Edit' }))
    const form = within(screen.getByRole('form', { name: 'Edit person' }))
    await person.type(form.getByLabelText(/Phone/), '5555 1234')
    await person.click(form.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain('country code')

    await person.clear(form.getByLabelText(/Phone/))
    await person.type(form.getByLabelText(/Phone/), '+372 5555 1234')
    await person.click(form.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit person' })).toBeNull())

    const [row] = must(await user.client.from('counterparties').select('phone').eq('id', tom))
    expect(row!.phone).toBe('+37255551234')
    await person.click(screen.getByText('Send a reminder'))
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')).toMatch(
        /^https:\/\/wa\.me\/37255551234\?text=/,
      ),
    )
    expect(screen.getByRole('link', { name: 'Text message' }).getAttribute('href')).toMatch(
      /^sms:\+37255551234\?&body=/,
    )
  })

  it('still works without one: the reminder opens a contact chooser', async () => {
    const user = await createUser()
    const s = await seed(user)
    const ann = await s.person('Ann')
    await s.pay(ann, 'to_them', 1_000n)
    const person = mount(user, `#/person/${ann}`)
    await person.click(await screen.findByText('Send a reminder'))
    expect(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')).toMatch(
      /^https:\/\/wa\.me\/\?text=/,
    )
  })

  it('can be given when a person is added on the Add screen, and is optional there', async () => {
    const user = await createUser()
    const person = mount(user, '#/add')
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.type(sheet.getByLabelText(/Phone/), '+372 5555 9999')
    await person.click(sheet.getByRole('button', { name: 'Add “Mart”' }))
    await person.click(screen.getByRole('button', { name: '5' }))
    await person.click(screen.getByTestId('save'))
    await waitFor(async () => {
      const rows = must(await user.client.from('counterparties').select('name, phone'))
      expect(rows).toEqual([{ name: 'Mart', phone: '+37255559999' }])
    })
  })

  it('refuses a number without a country code in the picker', async () => {
    const user = await createUser()
    const person = mount(user, '#/add')
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.type(sheet.getByLabelText(/Phone/), '5555 9999')
    expect(sheet.getByRole('alert').textContent).toContain('country code')
    expect(sheet.getByRole('button', { name: 'Add “Mart”' })).toHaveProperty('disabled', true)
  })

  it('is saved with an earlier debt for a new person', async () => {
    const user = await createUser()
    const person = mount(user, '#/opening')
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    await person.type(sheet.getByLabelText(/Phone/), '+372 5555 9999')
    await person.click(sheet.getByRole('button', { name: 'Add “Mart”' }))
    await person.click(screen.getByRole('button', { name: '5' }))
    await person.click(screen.getByTestId('save'))
    await waitFor(async () => {
      const rows = must(await user.client.from('counterparties').select('name, phone'))
      expect(rows).toEqual([{ name: 'Mart', phone: '+37255559999' }])
    })
  })
})
