// Seeds one test user and sample data. Local development only.
// Everything after user creation runs as that user, so RLS and the ledger
// functions are exercised exactly as the app will use them.
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import type { Database } from '../src/lib/database.types.ts'
import {
  type LedgerClient,
  parseAmount,
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordRepayment,
  reverseEntry,
} from '../src/lib/ledger/index.ts'

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name} (see .env.example)`)
  return value
}

const url = env('VITE_SUPABASE_URL')
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('Refusing to seed: this script only runs against a local Supabase stack')
}
const email = process.env['SEED_EMAIL'] || 'test@cashbook.local'
// Used once below; sign in to the app with an emailed code.
const password = randomUUID()

const options = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient<Database>(url, env('SUPABASE_SERVICE_ROLE_KEY'), options)
const client: LedgerClient = createClient<Database>(url, env('VITE_SUPABASE_ANON_KEY'), options)

function must<T>(result: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (result.error) throw new Error(result.error.message)
  return result.data as NonNullable<T>
}

const created = await admin.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  user_metadata: { display_name: 'Test User' },
})
if (created.error) {
  throw new Error(`${created.error.message}. To reseed, run "npm run db:reset" first.`)
}
const signedIn = await client.auth.signInWithPassword({ email, password })
if (signedIn.error) throw signedIn.error

const now = new Date()
const year = now.getFullYear()
// Dates in the current year that are never in the future.
const daysAgo = (days: number) => {
  const d = new Date(year, now.getMonth(), now.getDate() - days)
  const date = d.getFullYear() < year ? new Date(year, 0, 1) : d
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Signing up already created the books, accounts and starter categories.
async function starterBook(kind: 'personal' | 'fie') {
  const book = must(await client.from('books').select('id').eq('kind', kind).single())
  const accounts = must(
    await client.from('accounts').select('id, system_key').eq('book_id', book.id),
  )
  const categories = must(
    await client.from('categories').select('id, name').eq('book_id', book.id),
  )
  return {
    id: book.id,
    defaultAccount: accounts.find((a) => a.system_key === 'default')!.id,
    bank: accounts.find((a) => a.system_key === 'bank')!.id,
    category: (name: string) => categories.find((c) => c.name === name)!.id,
  }
}

const personal = await starterBook('personal')
const fie = await starterBook('fie')

const salary = personal.category('Salary')
const groceries = personal.category('Food')
const sales = fie.category('Sales')
const fuel = fie.category('Fuel')

const [tom, mari, jaan] = (
  await Promise.all(
    ['Tom', 'Mari', 'Jaan'].map(async (name) =>
      must(
        await client
          .from('counterparties')
          .insert({ book_id: personal.id, name })
          .select('id')
          .single(),
      ),
    ),
  )
).map((row) => row.id) as [string, string, string]

const eur = (amount: string) => parseAmount(amount, 'EUR')
const base = { currency: 'EUR' }
const own = { ...base, bookId: personal.id, accountId: personal.defaultAccount }
const biz = { ...base, bookId: fie.id, accountId: fie.bank }

// Recorded oldest first, so entry numbers run in date order.
await recordMoneyIn(client, { ...own, amountMinor: eur('1500'), date: daysAgo(20), description: 'Salary', categoryId: salary })
await recordMoneyOut(client, { ...own, amountMinor: eur('42.35'), date: daysAgo(12), description: 'Food shop', categoryId: groceries })
await recordMoneyIn(client, { ...biz, amountMinor: eur('800'), date: daysAgo(10), description: 'Customer payment', categoryId: sales })

// Lend, later a partial repayment: Tom still owes 20.00
await recordLend(client, { ...own, amountMinor: eur('50'), date: daysAgo(9), description: 'Lent to Tom', counterpartyId: tom })
await recordMoneyOut(client, { ...biz, amountMinor: eur('20'), date: daysAgo(8), description: 'Fuel', categoryId: fuel })

// Borrowed: the user owes Mari 100.00
await recordBorrow(client, { ...own, amountMinor: eur('100'), date: daysAgo(6), description: 'Borrowed from Mari', counterpartyId: mari })

// A mistake, then its reversal: Jaan nets to zero
const mistake = await recordLend(client, { ...own, amountMinor: eur('75'), date: daysAgo(4), description: 'Lent to Jaan (entered by mistake)', counterpartyId: jaan })
await reverseEntry(client, mistake)

await recordRepayment(client, { ...own, direction: 'in', amountMinor: eur('30'), date: daysAgo(2), description: 'Tom paid back', counterpartyId: tom })

console.log(`Seeded ${email}: books "Personal" and "FIE".`)
console.log('Sign in with an emailed code; local emails appear at http://127.0.0.1:54324')
