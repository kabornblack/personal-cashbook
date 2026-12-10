/** Read side: balances and totals come only from the SQL views. */
import type { Database } from './database.types.ts'
import type { LedgerClient } from './ledger/index.ts'

export interface Book {
  id: string
  name: string
  kind: 'personal' | 'fie' | 'company'
  baseCurrency: string
  fiscalYearStartMonth: number
  /** Entries dated on or before this cannot be added or moved. Absent in older copies. */
  lockedThrough?: string | null
}

export interface CounterpartyBalance {
  bookId: string
  counterpartyId: string
  name: string
  currency: string
  /** Positive: they owe you. Negative: you owe them. */
  balanceMinor: bigint
}

export interface YearSummary {
  bookId: string
  fiscalYear: number
  currency: string
  incomeMinor: bigint
  expenseMinor: bigint
  netMinor: bigint
  /** Parts of the three totals above that correct earlier fiscal years. */
  priorPeriodIncomeMinor: bigint
  priorPeriodExpenseMinor: bigint
  priorPeriodNetMinor: bigint
}

/** The fiscal year containing `date`, labelled by the year it starts in. */
export function fiscalYearOf(date: Date, startMonth: number): number {
  return date.getMonth() + 1 >= startMonth ? date.getFullYear() : date.getFullYear() - 1
}

export async function fetchBooks(client: LedgerClient): Promise<Book[]> {
  const { data, error } = await client
    .from('books')
    .select('id, name, kind, base_currency, fiscal_year_start_month, locked_through_date')
    .is('archived_at', null)
    .order('created_at')
  if (error) throw error
  return data.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseCurrency: row.base_currency,
    fiscalYearStartMonth: row.fiscal_year_start_month,
    lockedThrough: row.locked_through_date,
  }))
}

// Amounts are selected as text so they never pass through a JSON number.
export async function fetchCounterpartyBalances(
  client: LedgerClient,
): Promise<CounterpartyBalance[]> {
  const { data, error } = await client
    .from('v_counterparty_balances')
    .select('book_id, counterparty_id, name, currency, balance_minor::text')
    .order('name')
  if (error) throw error
  // View columns are typed nullable by the generator; these never are.
  return data.map((row) => ({
    bookId: row.book_id!,
    counterpartyId: row.counterparty_id!,
    name: row.name!,
    currency: row.currency!,
    balanceMinor: BigInt(row.balance_minor!),
  }))
}

export interface Person {
  bookId: string
  counterpartyId: string
  name: string
  archived: boolean
  /** Empty when nothing has ever been recorded for them. */
  balances: Array<{ currency: string; balanceMinor: bigint }>
  /** Their newest entry that has not been cancelled, by entry date. */
  lastActivity: Activity | null
}

export interface Activity {
  kind: Database['public']['Enums']['entry_kind']
  date: string
  /** When it was entered, which orders two entries of the same day. */
  recordedAt: string
  description: string
  amountMinor: bigint
  currency: string
}

function activityOf(
  entry:
    | {
        kind: Activity['kind']
        entry_date: string
        created_at: string
        description: string
        postings: Array<{ amount_minor: string; currency: string }>
      }
    | undefined,
): Activity | null {
  // Both sides of an entry are the same size; the positive one is the amount.
  const debit = entry?.postings.find((p) => !p.amount_minor.startsWith('-'))
  if (!entry || !debit) return null
  return {
    kind: entry.kind,
    date: entry.entry_date,
    recordedAt: entry.created_at,
    description: entry.description,
    amountMinor: BigInt(debit.amount_minor),
    currency: debit.currency,
  }
}

/** Most recently transacted first; those with nothing recorded last, by name. */
export const recentFirst = (a: Person, b: Person) =>
  (b.lastActivity?.date ?? '').localeCompare(a.lastActivity?.date ?? '') ||
  Date.parse(b.lastActivity?.recordedAt ?? '1970-01-01') -
    Date.parse(a.lastActivity?.recordedAt ?? '1970-01-01') ||
  a.name.localeCompare(b.name)

/**
 * Everyone, with their balances left-joined on. The view deliberately has no row
 * for a person with no postings, so a People list must start from counterparties.
 * Archived people are listed only while money is still outstanding.
 */
export async function fetchPeople(client: LedgerClient): Promise<Person[]> {
  const [people, balances] = await Promise.all([
    client
      .from('counterparties')
      .select(
        `id, book_id, name, archived_at,
         entries(kind, entry_date, created_at, description, postings(amount_minor::text, currency))`,
      )
      // Cancelled entries and the entries that cancel them are not "activity".
      .is('entries.reverses', null)
      .is('entries.reversed_by', null)
      .order('entry_date', { referencedTable: 'entries', ascending: false })
      .order('entry_number', { referencedTable: 'entries', ascending: false })
      .limit(1, { referencedTable: 'entries' })
      .order('name'),
    fetchCounterpartyBalances(client),
  ])
  if (people.error) throw people.error
  return people.data
    .map((row) => ({
      bookId: row.book_id,
      counterpartyId: row.id,
      name: row.name,
      archived: row.archived_at !== null,
      balances: balances
        .filter((b) => b.counterpartyId === row.id)
        .map(({ currency, balanceMinor }) => ({ currency, balanceMinor })),
      lastActivity: activityOf(row.entries[0]),
    }))
    .filter((p) => !p.archived || p.balances.some((b) => b.balanceMinor !== 0n))
}

export async function fetchYearSummaries(
  client: LedgerClient,
  bookId: string,
  fiscalYear: number,
): Promise<YearSummary[]> {
  const { data, error } = await client
    .from('v_cashbook_year_summary')
    .select(
      `book_id, fiscal_year, currency,
       income_minor::text, expense_minor::text, net_minor::text,
       prior_period_income_minor::text, prior_period_expense_minor::text,
       prior_period_net_minor::text`,
    )
    .eq('book_id', bookId)
    .eq('fiscal_year', fiscalYear)
    .order('currency')
  if (error) throw error
  return data.map((row) => ({
    bookId: row.book_id!,
    fiscalYear: row.fiscal_year!,
    currency: row.currency!,
    incomeMinor: BigInt(row.income_minor!),
    expenseMinor: BigInt(row.expense_minor!),
    netMinor: BigInt(row.net_minor!),
    priorPeriodIncomeMinor: BigInt(row.prior_period_income_minor!),
    priorPeriodExpenseMinor: BigInt(row.prior_period_expense_minor!),
    priorPeriodNetMinor: BigInt(row.prior_period_net_minor!),
  }))
}

export interface Category {
  id: string
  bookId: string
  name: string
  direction: 'income' | 'expense'
}

export interface Setup {
  books: Book[]
  /** Each book's default account, by book id. Money moves through it.. */
  defaultAccounts: Record<string, string>
  categories: Category[]
}

/** What recording an entry needs to know, none of which changes between entries. */
export async function fetchSetup(client: LedgerClient): Promise<Setup> {
  const [books, accounts, categories] = await Promise.all([
    fetchBooks(client),
    client.from('accounts').select('id, book_id').eq('system_key', 'default'),
    client
      .from('categories')
      .select('id, book_id, name, direction')
      .is('archived_at', null)
      .order('name'),
  ])
  if (accounts.error) throw accounts.error
  if (categories.error) throw categories.error
  return {
    books,
    defaultAccounts: Object.fromEntries(accounts.data.map((a) => [a.book_id, a.id])),
    // The first one is the default, which should not be a catch-all "Other".
    categories: categories.data
      .map((c) => ({ id: c.id, bookId: c.book_id, name: c.name, direction: c.direction }))
      .sort((a, b) => Number(/^other/i.test(a.name)) - Number(/^other/i.test(b.name))),
  }
}
