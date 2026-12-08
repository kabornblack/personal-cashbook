/** Read side: balances and totals come only from the SQL views. */
import type { LedgerClient } from './ledger/index.ts'

export interface Book {
  id: string
  name: string
  kind: 'personal' | 'fie' | 'company'
  baseCurrency: string
  fiscalYearStartMonth: number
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
    .select('id, name, kind, base_currency, fiscal_year_start_month')
    .is('archived_at', null)
    .order('created_at')
  if (error) throw error
  return data.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseCurrency: row.base_currency,
    fiscalYearStartMonth: row.fiscal_year_start_month,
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
}

/**
 * Everyone, with their balances left-joined on. The view deliberately has no row
 * for a person with no postings, so a People list must start from counterparties.
 * Archived people are listed only while money is still outstanding.
 */
export async function fetchPeople(client: LedgerClient): Promise<Person[]> {
  const [people, balances] = await Promise.all([
    client.from('counterparties').select('id, book_id, name, archived_at').order('name'),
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
