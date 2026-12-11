// @vitest-environment happy-dom
// The two personal buttons follow the balance this device holds, as wording only.
// What is recorded is decided by the server from the true balance, so a label that
// is out of date must never change what gets written.
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choiceLabel } from '../src/lib/entry.ts'
import { mount, seed } from './fixtures.tsx'
import { createUser, must, pool } from './helpers.ts'

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(cleanup)
afterAll(() => pool.end())

describe('choiceLabel', () => {
  it('follows the balance, for each branch', () => {
    // settled, or no one chosen
    expect(choiceLabel('paid_them', 0n)).toBe('I lent them')
    expect(choiceLabel('paid_me', 0n)).toBe('They lent me')
    // they owe you
    expect(choiceLabel('paid_them', 5000n)).toBe('I lent them')
    expect(choiceLabel('paid_me', 5000n)).toBe('They paid me back')
    // you owe them
    expect(choiceLabel('paid_them', -5000n)).toBe('I paid them back')
    expect(choiceLabel('paid_me', -5000n)).toBe('They lent me')
    // business ignores balances
    for (const b of [-1n, 0n, 1n]) {
      expect(choiceLabel('got_paid', b)).toBe('Income')
      expect(choiceLabel('spent', b)).toBe('Expenses')
    }
  })
})

const kind = () => screen.getByRole('group', { name: 'Kind of entry' })
const labels = () => within(kind()).getAllByRole('button').map((b) => b.textContent)
const chip = (name: string) =>
  within(screen.getByRole('group', { name: 'Recent people' })).getByRole('button', { name: new RegExp(name) })
const lastEntry = async (user: Awaited<ReturnType<typeof createUser>>) =>
  must(await user.client.from('entries').select('kind, description').order('entry_number', { ascending: false }).limit(1))[0]!

describe('on the Add screen', () => {
  it('says Personal and Business, and Income and Expenses', async () => {
    const user = await createUser()
    await seed(user)
    const person = mount(user, '#/add')
    await screen.findByRole('group', { name: 'Who the money is with' })
    await waitFor(() => expect(screen.getByTestId('second-row')).toHaveProperty('disabled', false))
    expect(within(screen.getByRole('group', { name: 'Who the money is with' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Personal', 'Business'])
    await person.click(screen.getByRole('button', { name: 'Business' }))
    expect(labels()).toEqual(['Income', 'Expenses'])
  })

  it('shows the settled wording with no one chosen, then follows whoever is chosen', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom') // owes you
    const ann = await s.person('Ann') // you owe her
    const bo = await s.person('Bo') // settled
    await s.pay(tom, 'to_them', 5_000n)
    await s.pay(ann, 'from_them', 3_000n)
    await s.pay(bo, 'to_them', 1_000n)
    await s.pay(bo, 'from_them', 1_000n)
    const person = mount(user, '#/add')
    await screen.findByRole('group', { name: 'Recent people' })
    await waitFor(() => expect(labels()).toEqual(['I lent them', 'They lent me']))

    await person.click(chip('Tom'))
    expect(labels()).toEqual(['I lent them', 'They paid me back'])
    await person.click(chip('Ann'))
    expect(labels()).toEqual(['I paid them back', 'They lent me'])
    await person.click(chip('Bo'))
    expect(labels()).toEqual(['I lent them', 'They lent me'])
    await person.click(chip('Tom'))
    expect(labels()).toEqual(['I lent them', 'They paid me back'])
  })

  it('keeps the chosen button chosen while the words change', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n)
    const person = mount(user, '#/add')
    await screen.findByRole('group', { name: 'Recent people' })
    await person.click(within(kind()).getAllByRole('button')[1]!)
    expect(within(kind()).getAllByRole('button')[1]!.getAttribute('aria-pressed')).toBe('true')
    await person.click(chip('Tom'))
    const second = within(kind()).getAllByRole('button')[1]!
    expect(second.textContent).toBe('They paid me back')
    expect(second.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('a stale label never changes what is recorded', () => {
  async function save(person: ReturnType<typeof mount>, tomName: string, button: number) {
    await person.click(chip(tomName))
    await person.click(within(kind()).getAllByRole('button')[button]!)
    await person.click(within(screen.getByRole('group', { name: 'Amount keypad' })).getByRole('button', { name: '1' }))
    await person.click(screen.getByTestId('save'))
  }

  it('says they owe you, but they have since paid in full: "They paid me back" is a borrow', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n) // Tom owes 50
    const person = mount(user, '#/add')
    await screen.findByRole('group', { name: 'Recent people' })
    await s.pay(tom, 'from_them', 5_000n) // behind the screen's back: now settled
    await person.click(chip('Tom'))
    expect(labels()).toEqual(['I lent them', 'They paid me back']) // stale
    await person.click(within(kind()).getAllByRole('button')[1]!)
    await person.click(within(screen.getByRole('group', { name: 'Amount keypad' })).getByRole('button', { name: '1' }))
    await person.click(screen.getByTestId('save'))
    await waitFor(async () => expect((await lastEntry(user)).kind).toBe('borrow'))
    expect((await lastEntry(user)).description).toBe('Borrowed from Tom')
  })

  it('says you owe them, but they now owe you: "I paid them back" is a loan', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'from_them', 5_000n) // you owe 50
    const person = mount(user, '#/add')
    await screen.findByRole('group', { name: 'Recent people' })
    await s.pay(tom, 'to_them', 10_000n) // behind the screen's back: Tom owes 50
    await person.click(chip('Tom'))
    expect(labels()).toEqual(['I paid them back', 'They lent me']) // stale
    await person.click(within(kind()).getAllByRole('button')[0]!)
    await person.click(within(screen.getByRole('group', { name: 'Amount keypad' })).getByRole('button', { name: '1' }))
    await person.click(screen.getByTestId('save'))
    await waitFor(async () => expect((await lastEntry(user)).kind).toBe('lend'))
    expect((await lastEntry(user)).description).toBe('Lent to Tom')
  })

  it('records the same thing whatever the button said: only the direction decides', async () => {
    // Same action (second button, 0.01), once under each wording, from true balances.
    const results: string[] = []
    for (const owed of [true, false]) {
      cleanup()
      localStorage.clear()
      const user = await createUser()
      const s = await seed(user)
      const tom = await s.person('Tom')
      await s.pay(tom, owed ? 'to_them' : 'from_them', 5_000n)
      const person = mount(user, '#/add')
      await screen.findByRole('group', { name: 'Recent people' })
      await save(person, 'Tom', 1)
      await waitFor(async () => expect(must(await user.client.from('entries').select('id')).length).toBe(2))
      const row = await lastEntry(user)
      results.push(`${owed ? 'owes you' : 'you owe'}: ${row.kind}`)
    }
    // "They paid me back" repays what they owe; "They lent me" is a new loan to you.
    expect(results).toEqual(['owes you: repayment_in', 'you owe: borrow'])
  })
})
