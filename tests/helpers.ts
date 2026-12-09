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

/** Tests write, break and TRUNCATE: every address they use must be this machine. */
function localOnly(name: string): string {
  const value = env(name)
  if (!['127.0.0.1', 'localhost'].includes(new URL(value).hostname)) {
    throw new Error(`Tests only run against a local Supabase stack, and ${name} is not one`)
  }
  return value
}

const url = localOnly('VITE_SUPABASE_URL')
const options = { auth: { persistSession: false, autoRefreshToken: false } }

export const admin = createClient<Database>(url, env('SUPABASE_SERVICE_ROLE_KEY'), options)
export const anonClient = (fetchImpl?: typeof fetch): LedgerClient =>
  createClient<Database>(url, env('VITE_SUPABASE_ANON_KEY'), {
    ...options,
    global: fetchImpl && { fetch: fetchImpl },
  })

export function must<T>(result: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (result.error) throw new Error(result.error.message)
  return result.data as NonNullable<T>
}

export interface User {
  id: string
  client: LedgerClient
  email: string
}

/** `fetchImpl` lets a test interfere with the user's requests. */
export async function createUser(fetchImpl?: typeof fetch): Promise<User> {
  const email = `test-${randomUUID()}@cashbook.local`
  const password = randomUUID()
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (created.error) throw created.error
  const client = anonClient(fetchImpl)
  const signedIn = await client.auth.signInWithPassword({ email, password })
  if (signedIn.error) throw signedIn.error
  return { id: created.data.user.id, client, email }
}

export async function createBook(user: User, fiscalYearStartMonth = 1) {
  const { client } = user
  // Users cannot create books themselves (v1 has no screen for it).
  const bookId = must(
    await admin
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

  // The book arrives with its built-in accounts and starter categories.
  const accounts = must(
    await client.from('accounts').select('id, name, kind, system_key').eq('book_id', bookId),
  )
  const categories = must(
    await client.from('categories').select('id, name, account_id').eq('book_id', bookId),
  )
  const system = (key: string) => accounts.find((a) => a.system_key === key)!.id
  const category = (name: string) => categories.find((c) => c.name === name)!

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
    defaultAccount: system('default'),
    bank: system('bank'),
    writeOff: system('write_off'),
    incomeAccount: category('Sales').account_id,
    expenseAccount: category('Fuel').account_id,
    incomeCategory: category('Sales').id,
    expenseCategory: category('Fuel').id,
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
export const pool = new pg.Pool({ connectionString: localOnly('SUPABASE_DB_URL'), max: 2 })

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
