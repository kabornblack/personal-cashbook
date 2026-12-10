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

/**
 * The database's answer to a request id that already recorded something else.
 * Sending it again can never help.
 */
export const REQUEST_MISMATCH = 'CB001'

/**
 * True when the same request, sent again, may well succeed: the answer was lost
 * on the way (no error code), the database was briefly unavailable or busy, or
 * the sign-in token needed renewing. Anything else is a refusal.
 */
export function isTransient(error: unknown): boolean {
  const code = error instanceof LedgerError ? error.code : undefined
  return !code || /^(08|40|53|57|PGRST00|PGRST30)/.test(code)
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
  /** The money account used: usually the book's default account. */
  accountId: string
  note?: string
  /** Name and number of the source document the entry rests on, e.g. 'Invoice 42'. */
  sourceDocRef?: string
  /**
   * Names one decision to record, e.g. one tap of Save. Send the same id with
   * every attempt and only one entry is written; the later attempts resolve to
   * it. A random UUID, unique within the book.
   */
  requestId?: string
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

/**
 * Which way money moved between you and a person, and nothing more. The database
 * decides from what is owed at that moment whether it is a loan, a borrowing or a
 * repayment, so a figure that is out of date on the device cannot make it fail.
 */
export interface PaymentArgs extends Omit<LendArgs, 'description'> {
  /** 'to_them': you paid them. 'from_them': they paid you. */
  direction: 'to_them' | 'from_them'
}

/** A debt that already existed. No money moves, so no money account is involved. */
export interface OpeningBalanceArgs extends Omit<CommonArgs, 'accountId'> {
  counterpartyId: string
  direction: 'owed_to_you' | 'owed_by_you'
}

/** Forgiving some or all of what a person owes you. No money moves. */
export interface WriteOffArgs extends Omit<CommonArgs, 'accountId'> {
  counterpartyId: string
}

/** An earlier debt to someone who is not in the book yet: both or neither. */
export interface OpeningBalanceForNewPersonArgs extends OpeningBalanceArgs {
  /** The new person's id, chosen on the device. */
  personId: string
  personName: string
  /** Optional: + and the country code. Saved with the person, in the same transaction. */
  personPhone?: string
}

type Own = 'bookId' | 'requestId'

/** What an edited entry should say instead. It stays in the original's book. */
export type Replacement =
  | ({ type: 'money_in' | 'money_out' } & Omit<MoneyInArgs, Own>)
  | ({ type: 'lend' | 'borrow' } & Omit<LendArgs, Own>)
  | ({ type: 'repayment' } & Omit<RepaymentArgs, Own>)
  | ({ type: 'payment' } & Omit<PaymentArgs, Own>)
  | ({ type: 'opening_balance' } & Omit<OpeningBalanceArgs, Own>)
  | ({ type: 'write_off' } & Omit<WriteOffArgs, Own>)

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

function facts(args: Omit<CommonArgs, 'accountId'>) {
  return {
    p_book_id: args.bookId,
    p_amount_minor: int8(args.amountMinor),
    p_currency: args.currency,
    p_entry_date: args.date,
    p_description: args.description,
    p_note: args.note,
    p_source_doc_ref: args.sourceDocRef,
    p_request_id: args.requestId,
  }
}

const common = (args: CommonArgs) => ({ ...facts(args), p_account_id: args.accountId })

/** The user's calendar date, which near midnight differs from the server's. */
function localToday(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Adds someone money can be lent to or borrowed from, in one book. Their account
 * is created by the database.
 *
 * The caller chooses the id (a random UUID), so that entries can name a person
 * not yet sent, and sending the same id again changes nothing. Two people may
 * share a name: whether a new name is someone already known is the user's
 * question to answer (see Picker), never this function's.
 */
export async function addPerson(
  client: LedgerClient,
  args: { id: string; bookId: string; name: string; phone?: string },
): Promise<string> {
  const { error } = await client
    .from('counterparties')
    .upsert(
      { id: args.id, book_id: args.bookId, name: args.name.trim(), phone: args.phone ?? null },
      { onConflict: 'id', ignoreDuplicates: true },
    )
  if (error) throw new LedgerError(error.message, error.code)
  return args.id
}

/**
 * Changes a person's name or phone number (null removes the number). Only what is
 * given changes. Their ledger is untouched.
 */
export async function updatePerson(
  client: LedgerClient,
  args: { id: string; name?: string; phone?: string | null },
): Promise<void> {
  const changes: { name?: string; phone?: string | null } = {}
  if (args.name !== undefined) changes.name = args.name.trim()
  if (args.phone !== undefined) changes.phone = args.phone
  const { data, error } = await client
    .from('counterparties')
    .update(changes)
    .eq('id', args.id)
    .select('id')
  if (error) throw new LedgerError(error.message, error.code)
  if (data.length === 0) throw new LedgerError('That person was not found')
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

export async function recordPayment(client: LedgerClient, args: PaymentArgs): Promise<string> {
  // No description: the database words it from what the entry turns out to be.
  const { p_description: _worded, ...rest } = common({ ...args, description: '' })
  return unwrap(
    await client.rpc('record_payment', {
      ...rest,
      p_direction: args.direction,
      p_counterparty_id: args.counterpartyId,
    }),
  )
}

/**
 * Adds a person and records what they already owed, or were owed, in one
 * transaction. If the debt is refused, no one is added. Sending it again, with the
 * same request id, changes nothing.
 */
export async function recordOpeningBalanceForNewPerson(
  client: LedgerClient,
  args: OpeningBalanceForNewPersonArgs,
): Promise<string> {
  return unwrap(
    await client.rpc('record_opening_balance_for_new_person', {
      ...facts(args),
      p_direction: args.direction,
      p_person_id: args.personId,
      p_person_name: args.personName.trim(),
      p_person_phone: args.personPhone,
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
  options: { date?: string; description?: string; sourceDocRef?: string; requestId?: string } = {},
): Promise<string> {
  return unwrap(
    await client.rpc('reverse_entry', {
      p_entry_id: entryId,
      p_entry_date: options.date,
      p_description: options.description,
      p_today: localToday(),
      p_source_doc_ref: options.sourceDocRef,
      p_request_id: options.requestId,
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
  options: { requestId?: string } = {},
): Promise<{ reversalId: string; replacementId: string }> {
  // The fields only some entry types have, read without narrowing on each type.
  const some = replacement as { accountId?: string; categoryId?: string; direction?: string }
  const data = unwrap(
    await client.rpc('edit_entry', {
      p_entry_id: entryId,
      p_today: localToday(),
      p_request_id: options.requestId,
      p_replacement: {
        type: replacement.type,
        // A string, so the amount never passes through a JSON number.
        amount_minor: replacement.amountMinor.toString(),
        currency: replacement.currency,
        entry_date: replacement.date,
        // A payment has none: the database words it from what it turns out to be.
        description: 'description' in replacement ? replacement.description : null,
        note: replacement.note ?? null,
        source_doc_ref: replacement.sourceDocRef ?? null,
        counterparty_id: replacement.counterpartyId ?? null,
        account_id: some.accountId ?? null,
        category_id: some.categoryId ?? null,
        direction: some.direction ?? null,
      },
    }),
  ) as { reversal_id: string; replacement_id: string }
  return { reversalId: data.reversal_id, replacementId: data.replacement_id }
}
