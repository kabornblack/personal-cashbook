/**
 * The ONLY way the app writes to the ledger. Screens pass plain facts; the
 * matching Postgres function builds the postings and writes entry + postings in
 * one transaction. The database enforces this: signed-in users have no INSERT,
 * UPDATE or DELETE on `entries` or `postings`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../database.types.ts'

export type LedgerClient = SupabaseClient<Database>

export class LedgerError extends Error {
  override name = 'LedgerError'
  readonly code: string | undefined
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

interface CommonArgs {
  bookId: string
  /** Always positive; the function chosen decides the direction. */
  amountMinor: bigint
  /** ISO 4217, upper case. */
  currency: string
  /** Calendar date, 'YYYY-MM-DD'. */
  date: string
  description: string
  /** The money account used: the book's cash or bank account. */
  cashAccountId: string
  note?: string
  /** Name and number of the source document the entry rests on, e.g. 'Invoice 42'. */
  sourceDocRef?: string
}

export interface MoneyInArgs extends CommonArgs {
  categoryId: string
  counterpartyId?: string
}
export type MoneyOutArgs = MoneyInArgs

export interface LendArgs extends CommonArgs {
  counterpartyId: string
}
export type BorrowArgs = LendArgs

export interface RepaymentArgs extends LendArgs {
  /** 'in': they pay you back. 'out': you pay them back. */
  direction: 'in' | 'out'
}

/** A debt that already existed. No money moves, so there is no cash account. */
export interface OpeningBalanceArgs extends Omit<CommonArgs, 'cashAccountId'> {
  counterpartyId: string
  direction: 'owed_to_you' | 'owed_by_you'
}

/** Forgiving some or all of what a person owes you. No money moves. */
export interface WriteOffArgs extends Omit<CommonArgs, 'cashAccountId'> {
  counterpartyId: string
}

/** What an edited entry should say instead. It stays in the original's book. */
export type Replacement =
  | ({ type: 'money_in' | 'money_out' } & Omit<MoneyInArgs, 'bookId'>)
  | ({ type: 'lend' | 'borrow' } & Omit<LendArgs, 'bookId'>)
  | ({ type: 'repayment' } & Omit<RepaymentArgs, 'bookId'>)
  | ({ type: 'opening_balance' } & Omit<OpeningBalanceArgs, 'bookId'>)
  | ({ type: 'write_off' } & Omit<WriteOffArgs, 'bookId'>)

// PostgREST reads a JSON string into a bigint parameter exactly, whereas a JSON
// number would pass through a float. The generated types only know `number`.
const int8 = (value: bigint): number => value.toString() as unknown as number

function unwrap<T>(result: {
  data: T | null
  error: { message: string; code?: string } | null
}): T {
  if (result.error) throw new LedgerError(result.error.message, result.error.code)
  if (result.data === null) throw new LedgerError('The database returned nothing')
  return result.data
}

function facts(args: Omit<CommonArgs, 'cashAccountId'>) {
  return {
    p_book_id: args.bookId,
    p_amount_minor: int8(args.amountMinor),
    p_currency: args.currency,
    p_entry_date: args.date,
    p_description: args.description,
    p_note: args.note,
    p_source_doc_ref: args.sourceDocRef,
  }
}

const common = (args: CommonArgs) => ({ ...facts(args), p_cash_account_id: args.cashAccountId })

/** The user's calendar date, which near midnight differs from the server's. */
function localToday(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Adds someone money can be lent to or borrowed from, in one book. Their account
 * is created by the database. Resolves to the person's id.
 */
export async function addPerson(
  client: LedgerClient,
  args: { bookId: string; name: string },
): Promise<string> {
  const result = await client
    .from('counterparties')
    .insert({ book_id: args.bookId, name: args.name.trim() })
    .select('id')
    .single()
  return unwrap(result).id
}

/** Each function resolves to the new entry's id. */
export async function recordMoneyIn(client: LedgerClient, args: MoneyInArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_money_in', {
      ...common(args),
      p_category_id: args.categoryId,
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

export async function recordMoneyOut(client: LedgerClient, args: MoneyOutArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_money_out', {
      ...common(args),
      p_category_id: args.categoryId,
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

export async function recordLend(client: LedgerClient, args: LendArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_lend', { ...common(args), p_counterparty_id: args.counterpartyId }),
  )
}

export async function recordBorrow(client: LedgerClient, args: BorrowArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_borrow', { ...common(args), p_counterparty_id: args.counterpartyId }),
  )
}

export async function recordRepayment(client: LedgerClient, args: RepaymentArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_repayment', {
      ...common(args),
      p_direction: args.direction,
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

export async function recordOpeningBalance(
  client: LedgerClient,
  args: OpeningBalanceArgs,
): Promise<string> {
  return unwrap(
    await client.rpc('record_opening_balance', {
      ...facts(args),
      p_direction: args.direction,
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

export async function recordWriteOff(client: LedgerClient, args: WriteOffArgs): Promise<string> {
  return unwrap(
    await client.rpc('record_write_off', {
      ...facts(args),
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

/**
 * Cancels an entry by writing its exact negation; this is "Delete" in the UI.
 * The reversal is dated like the original, or today if that date is locked.
 * It keeps the original's source document unless you name another.
 * Resolves to the reversing entry's id.
 */
export async function reverseEntry(
  client: LedgerClient,
  entryId: string,
  options: { date?: string; description?: string; sourceDocRef?: string } = {},
): Promise<string> {
  return unwrap(
    await client.rpc('reverse_entry', {
      p_entry_id: entryId,
      p_entry_date: options.date,
      p_description: options.description,
      p_today: localToday(),
      p_source_doc_ref: options.sourceDocRef,
    }),
  )
}

/**
 * "Edit" in the UI: reverses the entry and records the replacement in one
 * transaction. If the replacement is refused, nothing changes.
 */
export async function editEntry(
  client: LedgerClient,
  entryId: string,
  replacement: Replacement,
): Promise<{ reversalId: string; replacementId: string }> {
  // The fields only some entry types have, read without narrowing on each type.
  const some = replacement as { cashAccountId?: string; categoryId?: string; direction?: string }
  const data = unwrap(
    await client.rpc('edit_entry', {
      p_entry_id: entryId,
      p_today: localToday(),
      p_replacement: {
        type: replacement.type,
        // A string, so the amount never passes through a JSON number.
        amount_minor: replacement.amountMinor.toString(),
        currency: replacement.currency,
        entry_date: replacement.date,
        description: replacement.description,
        note: replacement.note ?? null,
        source_doc_ref: replacement.sourceDocRef ?? null,
        counterparty_id: replacement.counterpartyId ?? null,
        cash_account_id: some.cashAccountId ?? null,
        category_id: some.categoryId ?? null,
        direction: some.direction ?? null,
      },
    }),
  ) as { reversal_id: string; replacement_id: string }
  return { reversalId: data.reversal_id, replacementId: data.replacement_id }
}
