// Things lent that are not money: a drill, a book, a camera. An item has no
// amount and no postings, so nothing here can reach a balance, a year figure or an
// export. Only the ledger functions write the ledger; these write lent_items.
import type { LedgerClient } from './ledger/index.ts'
import { LedgerError } from './ledger/index.ts'

export interface LentItem {
  id: string
  bookId: string
  personId: string
  name: string
  lentOn: string
  dueOn: string | null
  note: string | null
}

export const itemsKey = ['items'] as const

const fail = (error: { message: string; code?: string }): never => {
  throw new LedgerError(error.message, error.code)
}

/** Everything still out, soonest due first; items with no due date come last. */
export async function fetchOpenItems(client: LedgerClient): Promise<LentItem[]> {
  const { data, error } = await client
    .from('lent_items')
    .select('id, book_id, counterparty_id, name, lent_on, due_on, note')
    .eq('status', 'out')
    .order('lent_on', { ascending: false })
  if (error) return fail(error)
  return dueFirst(
    data.map((r) => ({
      id: r.id,
      bookId: r.book_id,
      personId: r.counterparty_id,
      name: r.name,
      lentOn: r.lent_on,
      dueOn: r.due_on,
      note: r.note,
    })),
  )
}

/** Soonest due first, undated last; otherwise the most recently lent first. */
export function dueFirst(items: LentItem[]): LentItem[] {
  return [...items].sort((a, b) => {
    if (a.dueOn && b.dueOn && a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1
    if (a.dueOn && !b.dueOn) return -1
    if (!a.dueOn && b.dueOn) return 1
    return a.lentOn < b.lentOn ? 1 : a.lentOn > b.lentOn ? -1 : 0
  })
}

export function checkItem(args: { name: string; lentOn: string; dueOn?: string }): string | undefined {
  if (args.name.trim() === '') return 'Say what it is'
  if (args.lentOn === '') return 'Choose the date it was lent'
  if (args.dueOn && args.dueOn < args.lentOn) return 'It cannot be due back before it was lent'
  return undefined
}

export async function addLentItem(
  client: LedgerClient,
  args: {
    bookId: string
    personId: string
    name: string
    lentOn: string
    dueOn?: string
    note?: string
  },
): Promise<void> {
  const problem = checkItem(args)
  if (problem) throw new Error(problem)
  const { error } = await client.from('lent_items').insert({
    book_id: args.bookId,
    counterparty_id: args.personId,
    name: args.name.trim(),
    lent_on: args.lentOn,
    due_on: args.dueOn || null,
    note: args.note?.trim() || null,
  })
  if (error) fail(error)
}

/** Back with its owner, on `today`; or lost, which has no return date. */
export async function closeItem(
  client: LedgerClient,
  id: string,
  outcome: 'returned' | 'lost',
  today: string,
): Promise<void> {
  const { data, error } = await client
    .from('lent_items')
    .update(outcome === 'returned' ? { status: 'returned', returned_on: today } : { status: 'lost' })
    .eq('id', id)
    .eq('status', 'out')
    .select('id')
  if (error) return fail(error)
  if (data.length === 0) throw new Error('That item is no longer out.')
}
