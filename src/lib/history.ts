/** Reads that list entries. Like every read, they take whatever RLS lets through. */
import type { EntryRow } from './statement.ts'
import { yearBounds } from './statement.ts'
import type { LedgerClient } from './ledger/index.ts'
import type { Book } from './reports.ts'

const ENTRY_COLUMNS = `id, entry_number, entry_date, created_at, description, kind, note,
  source_doc_ref, reverses, reversed_by, replaces`

interface RawEntry {
  id: string
  entry_number: number
  entry_date: string
  created_at: string
  description: string
  kind: string
  note: string | null
  source_doc_ref: string | null
  reverses: string | null
  reversed_by: string | null
  replaces: string | null
}

const base = (e: RawEntry) => ({
  id: e.id,
  number: e.entry_number,
  date: e.entry_date,
  recordedAt: e.created_at,
  description: e.description,
  kind: e.kind,
  note: e.note,
  sourceDocRef: e.source_doc_ref,
  reverses: e.reverses,
  reversedBy: e.reversed_by,
  replaces: e.replaces,
})

export interface PersonStatement {
  phone: string | null
  rows: EntryRow[]
}

/** Every entry that touched this person's account, oldest first. */
export async function fetchStatement(
  client: LedgerClient,
  counterpartyId: string,
): Promise<PersonStatement> {
  const [entries, person] = await Promise.all([
    client
      .from('entries')
      .select(`${ENTRY_COLUMNS}, postings(amount_minor::text, currency, accounts(counterparty_id))`)
      .eq('counterparty_id', counterpartyId)
      .order('entry_number'),
    client.from('counterparties').select('phone').eq('id', counterpartyId).maybeSingle(),
  ])
  if (entries.error) throw entries.error
  if (person.error) throw person.error
  const rows: EntryRow[] = entries.data.map((e) => {
    const mine = e.postings.filter((p) => p.accounts?.counterparty_id === counterpartyId)
    return {
      ...base(e),
      currency: e.postings[0]?.currency ?? 'EUR',
      effectMinor: mine.reduce((sum, p) => sum + BigInt(p.amount_minor!), 0n),
    }
  })
  return { phone: person.data?.phone ?? null, rows }
}

/**
 * A business book's entries in one fiscal year, oldest first. The effect is what
 * the entry did to the year's net: money in is positive, money out negative.
 */
export async function fetchBusinessEntries(
  client: LedgerClient,
  book: Book,
  year: number,
): Promise<EntryRow[]> {
  const { from, to } = yearBounds(year, book.fiscalYearStartMonth)
  const { data, error } = await client
    .from('entries')
    .select(`${ENTRY_COLUMNS}, postings(amount_minor::text, currency, accounts(kind, name))`)
    .eq('book_id', book.id)
    .gte('entry_date', from)
    .lt('entry_date', to)
    .order('entry_number')
  if (error) throw error
  const rows: EntryRow[] = []
  for (const e of data) {
    const counted = e.postings.filter(
      (p) => p.accounts?.kind === 'income' || p.accounts?.kind === 'expense',
    )
    if (counted.length === 0) continue
    rows.push({
      ...base(e),
      currency: counted[0]!.currency,
      // Income is credited (negative) and expense debited (positive).
      effectMinor: -counted.reduce((sum, p) => sum + BigInt(p.amount_minor!), 0n),
      category: counted[0]!.accounts!.name,
    })
  }
  return rows
}

export interface EntryDetail extends EntryRow {
  bookId: string
  bookKind: Book['kind']
  /** Entries on or before this date cannot be changed. */
  lockedThrough: string | null
  person: { id: string; name: string } | null
  /** The positive side of the entry, which is its amount. */
  amountMinor: bigint
  accountId: string
  /** The system account an opening balance or write-off is posted against. */
  systemKey: string | null
  /** The entry that replaces this one, if it was changed rather than deleted. */
  replacedBy: { id: string; number: number } | null
  reversal: { id: string; number: number; date: string } | null
  /** What this entry cancels or replaces. */
  original: { id: string; number: number } | null
}

export async function fetchEntryDetail(
  client: LedgerClient,
  id: string,
): Promise<EntryDetail | null> {
  const { data, error } = await client
    .from('entries')
    .select(
      `${ENTRY_COLUMNS}, book_id, counterparty_id,
       books(kind, locked_through_date),
       counterparties(name),
       postings(amount_minor::text, currency, account_id, accounts(kind, name, system_key, counterparty_id))`,
    )
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data) return null

  const related = [data.reversed_by, data.reverses, data.replaces].filter(
    (x): x is string => x !== null,
  )
  const [others, replacement] = await Promise.all([
    related.length
      ? client.from('entries').select('id, entry_number, entry_date').in('id', related)
      : Promise.resolve({ data: [], error: null }),
    client.from('entries').select('id, entry_number').eq('replaces', id).maybeSingle(),
  ])
  if (others.error) throw others.error
  if (replacement.error) throw replacement.error
  const known = (rid: string | null) => others.data?.find((o) => o.id === rid)

  const debit = data.postings.find((p) => !p.amount_minor!.startsWith('-')) ?? data.postings[0]!
  // The side that is not money: a person, a category, or the opening-balance account.
  const other = data.postings.find((p) => p !== debit) ?? debit
  const personPosting = data.postings.find((p) => p.accounts?.counterparty_id)
  const category = data.postings.find(
    (p) => p.accounts?.kind === 'income' || p.accounts?.kind === 'expense',
  )
  const systemSide = data.postings.find((p) => p.accounts?.system_key && !p.accounts.counterparty_id)

  const reversal = known(data.reversed_by)
  const originalId = data.reverses ?? data.replaces
  const original = known(originalId)
  return {
    ...base(data),
    currency: debit.currency,
    effectMinor: personPosting ? BigInt(personPosting.amount_minor!) : 0n,
    category: category?.accounts?.name,
    bookId: data.book_id,
    bookKind: data.books!.kind,
    lockedThrough: data.books!.locked_through_date,
    person: data.counterparty_id
      ? { id: data.counterparty_id, name: data.counterparties?.name ?? '' }
      : null,
    amountMinor: BigInt(debit.amount_minor!),
    accountId: other.account_id,
    systemKey: systemSide?.accounts?.system_key ?? null,
    replacedBy: replacement.data
      ? { id: replacement.data.id, number: replacement.data.entry_number }
      : null,
    reversal: reversal
      ? { id: reversal.id, number: reversal.entry_number, date: reversal.entry_date }
      : null,
    original: original ? { id: original.id, number: original.entry_number } : null,
  }
}
