// @vitest-environment happy-dom
// Lent items: things that are not money. They are recorded, shown on the person's
// page and on Home, and closed as returned or lost; and they never reach a
// balance, a year figure or an export.
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchYearExport } from '../src/lib/history.ts'
import { dueFirst, type LentItem } from '../src/lib/items.ts'
import { fetchPeople, fetchYearSummaries } from '../src/lib/reports.ts'
import { mount, seed, today, year } from './fixtures.tsx'
import { createUser, must, pool } from './helpers.ts'

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  window.location.hash = ''
  localStorage.clear()
})
afterEach(cleanup)
afterAll(() => pool.end())

const rows = async (user: Awaited<ReturnType<typeof createUser>>) =>
  must(await user.client.from('lent_items').select('name, status, returned_on, due_on, note, lent_on'))

describe('lent items', () => {
  it('records one from the person’s page, and shows it under the statement', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    const person = mount(user, `#/person/${tom}`)

    await person.click(await screen.findByRole('link', { name: 'Lend an item' }))
    const form = within(await screen.findByRole('form', { name: 'Lend an item' }))
    // Chosen already: it is Tom's page it came from.
    expect((form.getByLabelText('Who has it?') as HTMLSelectElement).value).toBe(tom)
    await person.click(form.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Say what it is')

    await person.type(form.getByLabelText('What is it?'), 'Drill')
    await person.type(form.getByLabelText(/Note/), 'Red case')
    await person.type(form.getByLabelText(/Due back/), `${year + 1}-01-15`)
    await person.click(form.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(window.location.hash).toBe(`#/person/${tom}`))
    const item = await screen.findByTestId('item-Drill')
    expect(item.textContent).toContain('Red case')
    expect(item.textContent).toContain('Due back')
    expect(await rows(user)).toEqual([
      { name: 'Drill', status: 'out', returned_on: null, due_on: `${year + 1}-01-15`, note: 'Red case', lent_on: today },
    ])
  })

  it('will not be due back before it was lent', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    const person = mount(user, `#/item/new/${tom}`)
    const form = within(await screen.findByRole('form', { name: 'Lend an item' }))
    await person.type(form.getByLabelText('What is it?'), 'Book')
    await person.type(form.getByLabelText(/Due back/), `${year - 1}-01-01`)
    await person.click(form.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain('before it was lent')
    expect(await rows(user)).toHaveLength(0)
  })

  it('is marked returned, which takes it off the list and dates the return', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    must(
      await user.client.from('lent_items').insert({
        book_id: s.personal.id, counterparty_id: tom, name: 'Camera', lent_on: today,
      }),
    )
    const person = mount(user, `#/person/${tom}`)
    await screen.findByTestId('item-Camera')
    await person.click(screen.getByRole('button', { name: 'Returned: Camera' }))
    await waitFor(() => expect(screen.queryByTestId('item-Camera')).toBeNull())
    expect(await rows(user)).toMatchObject([{ name: 'Camera', status: 'returned', returned_on: today }])
    expect(screen.getByText(/No items out with Tom/)).toBeTruthy()
  })

  it('is marked lost only after a question', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    must(
      await user.client.from('lent_items').insert({
        book_id: s.personal.id, counterparty_id: tom, name: 'Ladder', lent_on: today,
      }),
    )
    const person = mount(user, `#/person/${tom}`)
    await screen.findByTestId('item-Ladder')
    await person.click(screen.getByRole('button', { name: 'Lost: Ladder' }))
    expect(await rows(user)).toMatchObject([{ status: 'out' }])
    await person.click(screen.getByRole('button', { name: 'Keep it out' }))
    expect(await rows(user)).toMatchObject([{ status: 'out' }])
    await person.click(screen.getByRole('button', { name: 'Lost: Ladder' }))
    await person.click(screen.getByRole('button', { name: 'Yes, it is lost' }))
    await waitFor(() => expect(screen.queryByTestId('item-Ladder')).toBeNull())
    expect(await rows(user)).toMatchObject([{ status: 'lost', returned_on: null }])
  })

  it('shows a count on Home only when something is out, and lists them all', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    const ann = await s.person('Ann')
    const person = mount(user, '')
    await screen.findByTestId(`person-Tom`)
    expect(screen.queryByTestId('items-out')).toBeNull()

    for (const [who, name] of [[tom, 'Drill'], [ann, 'Book']] as const) {
      must(
        await user.client.from('lent_items').insert({
          book_id: s.personal.id, counterparty_id: who, name, lent_on: today,
        }),
      )
    }
    cleanup()
    const again = mount(user, '')
    const count = await screen.findByTestId('items-out')
    expect(count.textContent).toContain('2 items lent out')
    await again.click(count)
    expect(await screen.findByTestId('item-Drill')).toBeTruthy()
    expect(screen.getByTestId('item-Drill').textContent).toContain('Tom')
    expect(screen.getByTestId('item-Book').textContent).toContain('Ann')
    void person
  })

  it('can be lent to someone new, from Home', async () => {
    const user = await createUser()
    await seed(user)
    const person = mount(user, '#/item/new')
    const form = within(await screen.findByRole('form', { name: 'Lend an item' }))
    await person.type(form.getByLabelText('What is it?'), 'Tent')
    await person.selectOptions(form.getByLabelText('Who has it?'), 'Someone new…')
    await person.type(form.getByLabelText('Their name'), 'Mart')
    await person.click(form.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(window.location.hash).toBe('#/items'))
    const people = must(await user.client.from('counterparties').select('name'))
    expect(people).toEqual([{ name: 'Mart' }])
    expect(await rows(user)).toMatchObject([{ name: 'Tent', status: 'out' }])
    // Nothing recorded with them but the item.
    const [mart] = await fetchPeople(user.client)
    expect(mart!.balances).toEqual([])
  })

  it('never reaches a balance, a year figure, an entry or an export', async () => {
    const user = await createUser()
    const s = await seed(user)
    const tom = await s.person('Tom')
    await s.pay(tom, 'to_them', 5_000n)
    await s.business('in', 10_000n, 'Sales')
    const snapshot = async () => ({
      people: await fetchPeople(user.client),
      year: await fetchYearSummaries(user.client, s.fie.id, year),
      exported: await fetchYearExport(user.client, s.fie, year),
      entries: must(await user.client.from('entries').select('id')).length,
      postings: must(await user.client.from('postings').select('id')).length,
    })
    const before = await snapshot()
    must(
      await user.client.from('lent_items').insert({
        book_id: s.personal.id, counterparty_id: tom, name: 'Drill', lent_on: today,
      }),
    )
    const person = mount(user, `#/person/${tom}`)
    await screen.findByTestId('item-Drill')
    await person.click(screen.getByRole('button', { name: 'Returned: Drill' }))
    await waitFor(() => expect(screen.queryByTestId('item-Drill')).toBeNull())
    expect(await snapshot()).toEqual(before)
  })
})

describe('ordering', () => {
  const item = (name: string, lentOn: string, dueOn: string | null): LentItem => ({
    id: name, bookId: 'b', personId: 'p', name, lentOn, dueOn, note: null,
  })
  it('puts the soonest due first and the undated last', () => {
    const list = dueFirst([
      item('none-old', '2026-01-01', null),
      item('later', '2026-02-01', '2026-09-01'),
      item('none-new', '2026-03-01', null),
      item('soon', '2026-02-01', '2026-05-01'),
    ])
    expect(list.map((i) => i.name)).toEqual(['soon', 'later', 'none-new', 'none-old'])
  })
})
