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

export const recentKey = ['recent'] as const

/**
 * The latest entries across both books, in the order they were recorded, newest
 * first. The sign is the direction of the money for you: in is positive, out
 * negative. An entry that moved no money (an earlier debt, a write-off) has no
 * direction and writes its amount plainly.
 */
export async function fetchRecentEntries(client: LedgerClient, limit = 8): Promise<EntryRow[]> {
  const { data, error } = await client
    .from('entries')
    .select(
      `${ENTRY_COLUMNS}, postings(amount_minor::text, currency, accounts(kind, system_key, counterparty_id))`,
    )
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data.map((e) => {
    const money = e.postings.find((p) => p.accounts?.system_key === 'default')
    const debit = e.postings.find((p) => !p.amount_minor!.startsWith('-')) ?? e.postings[0]
    const currency = (money ?? debit)?.currency ?? 'EUR'
    return {
      ...base(e),
      currency,
      effectMinor: money ? BigInt(money.amount_minor!) : 0n,
      shownMinor: money ? BigInt(money.amount_minor!) : BigInt(debit?.amount_minor ?? '0'),
    }
  })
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

/** One numbered entry of the cash book, as the exports carry it. Nothing is left out. */
export interface ExportRow {
  number: number
  date: string
  sourceDocRef: string
  /** As the server wrote it. */
  description: string
  /** In plain words: "Money in", "Lent", "Opening balance". */
  kind: string
  /** The person, if the entry is with one. */
  person: string
  debitAccount: string
  creditAccount: string
  /** The size of the entry, always positive. */
  amountMinor: bigint
  currency: string
  /** What it did to the year's net: money in positive, money out negative, else 0. */
  netEffectMinor: bigint
  note: string
  /** Whether it was cancelled, cancels another, or replaces one. */
  status: string
  recordedAt: string
}

const KIND_WORDS: Record<string, string> = {
  money_in: 'Money in',
  money_out: 'Money out',
  lend: 'Lent',
  borrow: 'Borrowed',
  repayment_in: 'Paid back to you',
  repayment_out: 'You paid back',
  transfer: 'Moved between accounts',
}

/**
 * Every entry of a business book dated in a fiscal year, in the order recorded:
 * opening balances, write-offs, cancelled entries and the entries that cancel them
 * included. The net-effect column adds up to the year's net.
 */
export async function fetchYearExport(
  client: LedgerClient,
  book: Book,
  year: number,
): Promise<ExportRow[]> {
  const { from, to } = yearBounds(year, book.fiscalYearStartMonth)
  const { data, error } = await client
    .from('entries')
    .select(
      `${ENTRY_COLUMNS}, counterparties(name),
       postings(amount_minor::text, currency, accounts(kind, name, system_key))`,
    )
    .eq('book_id', book.id)
    .gte('entry_date', from)
    .lt('entry_date', to)
    .order('entry_number')
  if (error) throw error

  // An entry may be cancelled by one dated outside the year (after a lock, today).
  const inYear = new Set(data.map((e) => e.id))
  const outside = [
    ...new Set(data.flatMap((e) => [e.reverses, e.reversed_by, e.replaces])),
  ].filter((id): id is string => id !== null && !inYear.has(id))
  const others = outside.length
    ? await client.from('entries').select('id, entry_number, entry_date').in('id', outside)
    : { data: [], error: null }
  if (others.error) throw others.error
  const name = (id: string) => {
    const known = data.find((e) => e.id === id)
    if (known) return `entry ${known.entry_number}`
    const far = others.data?.find((e) => e.id === id)
    return far ? `entry ${far.entry_number} (dated ${far.entry_date})` : 'an entry'
  }

  return data.map((e) => {
    const debits = e.postings.filter((p) => !p.amount_minor!.startsWith('-'))
    const credits = e.postings.filter((p) => p.amount_minor!.startsWith('-'))
    const counted = e.postings.filter(
      (p) => p.accounts?.kind === 'income' || p.accounts?.kind === 'expense',
    )
    const systemKey = e.postings.find((p) => p.accounts?.system_key)?.accounts?.system_key
    const kind =
      e.kind === 'adjustment'
        ? systemKey === 'opening_balance'
          ? 'Opening balance'
          : systemKey === 'write_off'
            ? 'Written off'
            : 'Adjustment'
        : (KIND_WORDS[e.kind] ?? e.kind)
    const statuses: string[] = []
    if (e.reversed_by) {
      statuses.push(
        data.some((o) => o.replaces === e.id)
          ? `Changed; cancelled by ${name(e.reversed_by)}`
          : `Cancelled by ${name(e.reversed_by)}`,
      )
    }
    if (e.reverses) statuses.push(`Cancels ${name(e.reverses)}`)
    if (e.replaces) statuses.push(`Replaces ${name(e.replaces)}`)
    return {
      number: e.entry_number,
      date: e.entry_date,
      sourceDocRef: e.source_doc_ref ?? '',
      description: e.description,
      kind,
      person: e.counterparties?.name ?? '',
      debitAccount: debits.map((p) => p.accounts?.name ?? '').join(' + '),
      creditAccount: credits.map((p) => p.accounts?.name ?? '').join(' + '),
      amountMinor: debits.reduce((sum, p) => sum + BigInt(p.amount_minor!), 0n),
      currency: e.postings[0]?.currency ?? book.baseCurrency,
      netEffectMinor: -counted.reduce((sum, p) => sum + BigInt(p.amount_minor!), 0n),
      note: e.note ?? '',
      status: statuses.join('; '),
      recordedAt: e.created_at,
    }
  })
}
