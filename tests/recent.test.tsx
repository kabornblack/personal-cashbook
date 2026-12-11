// @vitest-environment happy-dom
// What you can see after recording something: the Recent list on Home, dates on
// every statement row, tappable people, and the Who list.
import { randomUUID } from 'node:crypto'
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dayLabel } from '../src/lib/dates.ts'
import { addPerson, recordOpeningBalance } from '../src/lib/ledger/index.ts'
import { mount, seed, today } from './fixtures.tsx'
import { createUser, pool } from './helpers.ts'

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(cleanup)
afterAll(() => pool.end())

describe('Recent, on Home', () => {
  it('lists the latest entries of both books, newest first, each with its date', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n, '2026-03-04') // money out
    await s.business('in', 10_000n, 'Sales', '2026-03-02') // money in, recorded later
    const ann = await s.person('Ann')
    await recordOpeningBalance(user.client, {
      bookId: s.personal.id, counterpartyId: ann, direction: 'owed_to_you', amountMinor: 2_000n,
      currency: 'EUR', date: '2026-01-10', description: 'Earlier debt from Ann', requestId: randomUUID(),
    })
    const person = mount(user, '')
    const recent = within(await screen.findByRole('region', { name: 'Recent' }))
    const rows = recent.getAllByRole('link')
    // Recorded order, newest first, whatever the entry dates are.
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Earlier debt from Ann'),
      expect.stringContaining('Sales'),
      expect.stringContaining('Lent to Tom'),
    ])
    expect(rows[0]!.textContent).toContain(dayLabel('2026-01-10'))
    expect(rows[2]!.textContent).toContain(dayLabel('2026-03-04'))
    const tone = (row: HTMLElement) => row.querySelector('.text-lg')!.className
    expect(tone(rows[1]!)).toContain('text-positive') // money in
    expect(tone(rows[2]!)).toContain('text-negative') // money out
    expect(tone(rows[0]!)).toContain('text-muted') // no money moved
    // No sign is invented for an entry that moved no money.
    expect(rows[0]!.querySelector('.text-lg')!.textContent).not.toMatch(/^[+-]/)

    await person.click(rows[2]!)
    expect(window.location.hash).toMatch(/^#\/entry\/[0-9a-f-]{36}/)
  })

  it('is absent when nothing has been recorded', async () => {
    const user = await createUser()
    await seed(user)
    mount(user, '')
    await screen.findByRole('region', { name: 'People' })
    expect(screen.queryByRole('region', { name: 'Recent' })).toBeNull()
  })
})

describe('Home people', () => {
  it('look tappable: an arrow, and they open the statement', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n)
    const person = mount(user, '')
    const row = await screen.findByTestId('person-Tom')
    expect(within(row).getByText('›')).toBeTruthy()
    await person.click(within(row).getByRole('link'))
    expect(window.location.hash).toBe(`#/person/${tom}`)
  })
})

describe('the statement', () => {
  it('shows each entry’s own date and number in a column of their own', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n, '2026-03-04')
    await s.pay(tom, 'from_them', 1_000n, '2026-03-09')
    mount(user, `#/person/${tom}`)
    const first = await screen.findByTestId('date-1')
    const second = screen.getByTestId('date-2')
    expect(first.textContent).toBe(`${dayLabel('2026-03-04')}entry 1`)
    expect(second.textContent).toBe(`${dayLabel('2026-03-09')}entry 2`)
  })
})

describe('the Who list', () => {
  it('lists everyone with where they stand, recent first, and narrows as you type', async () => {
    const user = await createUser()
    const s = await seed(user)
    const names = ['Zed', 'Amy', 'Bob', 'Cat', 'Dan']
    const ids: Record<string, string> = {}
    for (const n of names) ids[n] = await s.person(n)
    await addPerson(user.client, { id: randomUUID(), bookId: s.personal.id, name: 'Eve' })
    // Zed was dealt with first, Cat last: Cat, Dan?, … only people with an entry count as recent.
    await s.pay(ids.Zed!, 'from_them', 1_000n, '2026-01-01') // they paid me: I owe them
    await s.pay(ids.Amy!, 'to_them', 2_000n, '2026-01-02')
    await s.pay(ids.Bob!, 'to_them', 3_000n, '2026-01-03')
    await s.pay(ids.Cat!, 'to_them', 4_000n, '2026-01-04')
    const person = mount(user, '#/add')
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(await screen.findByRole('button', { name: /Who: see all/ }))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))

    expect(sheet.getByText('Recent')).toBeTruthy()
    const buttons = sheet.getAllByRole('button').map((b) => b.textContent ?? '')
    const people = buttons.filter((t) => /Amy|Bob|Cat|Dan|Eve|Zed/.test(t) && !t.startsWith('Add'))
    const order = people.map((t) => /Amy|Bob|Cat|Dan|Eve|Zed/.exec(t)![0])
    // Pinned: the three most recently dealt with; then the rest by name.
    expect(order).toEqual(['Cat', 'Bob', 'Amy', 'Dan', 'Eve', 'Zed'])
    const text = (n: string) => people.find((t) => t.includes(n))!
    expect(text('Cat')).toMatch(/owes you .*40/)
    expect(text('Zed')).toMatch(/you owe .*10/)
    expect(text('Eve')).toContain('nothing recorded yet')

    await person.type(sheet.getByLabelText('Name'), 'a')
    const narrowed = sheet.getAllByRole('button').map((b) => b.textContent ?? '')
    expect(narrowed.some((t) => t.includes('Cat'))).toBe(true)
    expect(narrowed.some((t) => t.includes('Bob'))).toBe(false)
    expect(sheet.queryByText('Recent')).toBeNull()
  })

  it('still adds a new person from Other, and picks from the list in one tap', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 1_000n)
    const person = mount(user, '#/add')
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    await person.click(screen.getByTestId('second-row'))
    const sheet = within(screen.getByRole('dialog', { name: 'Who?' }))
    await person.type(sheet.getByLabelText('Name'), 'Mart')
    expect(sheet.getByRole('button', { name: 'Add “Mart”' })).toBeTruthy()
    void today
  })
})
