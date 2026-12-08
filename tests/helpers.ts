// Fixtures for tests against the local Supabase stack. Every test file creates
// its own users, so runs never depend on seed data. Ledger rows cannot be
// deleted (that is the point), so reset with `npm run db:reset` when wanted.
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import type { Database } from '../src/lib/database.types.ts'
import type { LedgerClient } from '../src/lib/ledger/index.ts'

function env(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing ${name}. Run "supabase start" then "npm run env:local".`)
  }
  return value
}

const url = env('VITE_SUPABASE_URL')
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('Tests only run against a local Supabase stack')
}
const options = { auth: { persistSession: false, autoRefreshToken: false } }

export const admin = createClient<Database>(url, env('SUPABASE_SERVICE_ROLE_KEY'), options)
export const anonClient = (): LedgerClient =>
  createClient<Database>(url, env('VITE_SUPABASE_ANON_KEY'), options)

export function must<T>(result: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (result.error) throw new Error(result.error.message)
  return result.data as NonNullable<T>
}

export interface User {
  id: string
  client: LedgerClient
  email: string
}

export async function createUser(): Promise<User> {
  const email = `test-${randomUUID()}@cashbook.local`
  const password = randomUUID()
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (created.error) throw created.error
  const client = anonClient()
  const signedIn = await client.auth.signInWithPassword({ email, password })
  if (signedIn.error) throw signedIn.error
  return { id: created.data.user.id, client, email }
}

export async function createBook(user: User, fiscalYearStartMonth = 1) {
  const { client } = user
  const bookId = must(
    await client
      .from('books')
      .insert({
        owner_id: user.id,
        kind: 'fie',
        name: 'Book',
        base_currency: 'EUR',
        fiscal_year_start_month: fiscalYearStartMonth,
      })
      .select('id')
      .single(),
  ).id

  async function account(
    kind: Database['public']['Enums']['account_kind'],
    name: string,
    systemKey?: string,
  ) {
    return must(
      await client
        .from('accounts')
        .insert({ book_id: bookId, kind, name, system_key: systemKey })
        .select('id')
        .single(),
    ).id
  }

  const cash = await account('asset', 'Cash', 'cash')
  const bank = await account('asset', 'Bank', 'bank')
  await account('equity', 'Opening balance', 'opening_balance')
  await account('equity', 'Owner equity', 'owner_equity')
  const badDebt = await account('expense', 'Written off', 'bad_debt')
  const incomeAccount = await account('income', 'Sales')
  const expenseAccount = await account('expense', 'Fuel')

  async function category(direction: 'income' | 'expense', accountId: string, name: string) {
    return must(
      await client
        .from('categories')
        .insert({
          book_id: bookId,
          name,
          direction,
          account_id: accountId,
          account_kind: direction,
        })
        .select('id')
        .single(),
    ).id
  }
  const incomeCategory = await category('income', incomeAccount, 'Sales')
  const expenseCategory = await category('expense', expenseAccount, 'Fuel')

  async function counterparty(name: string) {
    const id = must(
      await client.from('counterparties').insert({ book_id: bookId, name }).select('id').single(),
    ).id
    const accountId = must(
      await client.from('accounts').select('id').eq('counterparty_id', id).single(),
    ).id
    return { id, accountId }
  }

  return {
    id: bookId,
    cash,
    bank,
    badDebt,
    incomeAccount,
    expenseAccount,
    incomeCategory,
    expenseCategory,
    counterparty,
    tom: await counterparty('Tom'),
  }
}

export type TestBook = Awaited<ReturnType<typeof createBook>>

export async function postingsOf(client: LedgerClient, entryId: string) {
  const rows = must(
    await client
      .from('postings')
      .select('account_id, book_id, amount_minor::text, currency')
      .eq('entry_id', entryId),
  )
  return rows
    .map((r) => ({
      accountId: r.account_id,
      bookId: r.book_id,
      amount: BigInt(r.amount_minor),
      currency: r.currency,
    }))
    .sort((a, b) => (a.amount > b.amount ? -1 : 1)) // debit (positive) first
}

export const entryById = async (client: LedgerClient, id: string) =>
  must(await client.from('entries').select('*').eq('id', id).single())

/** Uploads a small file into the user's receipt folder and returns its path. */
export async function uploadReceipt(user: User, name: string = randomUUID()): Promise<string> {
  const path = `${user.id}/${name}.png`
  const { error } = await user.client.storage
    .from('receipts')
    .upload(path, new Blob(['png'], { type: 'image/png' }), { contentType: 'image/png' })
  if (error) throw error
  return path
}

// ---------------------------------------------------------------------------
// Direct SQL, for what the HTTP API cannot express: several statements in one
// transaction.
// ---------------------------------------------------------------------------
export const pool = new pg.Pool({ connectionString: env('SUPABASE_DB_URL'), max: 2 })

export type Query = (sql: string, params?: unknown[]) => Promise<pg.QueryResult>

/** Runs `work` in one transaction; with `userId`, as that authenticated user. */
export async function transaction<T>(
  work: (query: Query) => Promise<T>,
  userId?: string,
): Promise<T> {
  const connection = await pool.connect()
  const query: Query = (sql, params) => connection.query(sql, params)
  try {
    await query('begin')
    if (userId) {
      await query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await query('set local role authenticated')
    }
    const result = await work(query)
    await query('commit')
    return result
  } catch (error) {
    await query('rollback')
    throw error
  } finally {
    connection.release()
  }
}

export async function insertEntry(query: Query, book: TestBook, userId: string): Promise<string> {
  const { rows } = await query(
    `insert into public.entries (book_id, entry_date, description, kind, created_by)
     values ($1, '2026-03-01', 'raw', 'transfer', $2) returning id`,
    [book.id, userId],
  )
  return rows[0].id as string
}

export async function insertPosting(
  query: Query,
  book: TestBook,
  entryId: string,
  accountId: string,
  amount: number,
  currency = 'EUR',
) {
  await query(
    `insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
     values ($1, $2, $3, $4, $5)`,
    [entryId, accountId, book.id, amount, currency],
  )
}
