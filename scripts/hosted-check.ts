// End-to-end check of a deployed Supabase project through its real services:
// Auth, the API and Storage. Creates two throwaway users, and removes them and
// everything they made. Sends no email. Never prints a key, code or token.
//
//   node --env-file=.env.hosted scripts/hosted-check.ts
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { purgeAccount } from '../src/lib/account.ts'
import type { Database } from '../src/lib/database.types.ts'
import { type LedgerClient, recordLend } from '../src/lib/ledger/index.ts'
import { requestCode } from '../src/lib/signIn.ts'

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name} (see README, "Deploying")`)
  return value
}

const url = env('HOSTED_SUPABASE_URL')
const options = { auth: { persistSession: false, autoRefreshToken: false } }
const anonKey = env('HOSTED_ANON_KEY')
const admin = createClient<Database>(url, env('HOSTED_SERVICE_ROLE_KEY'), options)
const visitor = (): LedgerClient => createClient<Database>(url, anonKey, options)

let failures = 0
function check(name: string, passed: boolean, detail = '') {
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`)
}
function must<T>(step: string, result: { data: T; error: { message: string } | null }) {
  if (result.error) throw new Error(`${step}: ${result.error.message}`)
  return result.data as NonNullable<T>
}

const created: { id: string; client: LedgerClient }[] = []

/** A real session from the Auth service, using the code it would have emailed. */
async function signedIn(): Promise<{ id: string; client: LedgerClient }> {
  const email = `hosted-check-${randomUUID()}@example.com`
  const user = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (user.error) throw new Error(`create user: ${user.error.message}`)
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (link.error) throw new Error(`make code: ${link.error.message}`)
  const code = link.data.properties.email_otp
  check('emailed code has six digits', /^\d{6}$/.test(code), `${code.length} characters`)
  const client = visitor()
  must('verify code', await client.auth.verifyOtp({ email, token: code, type: 'email' }))
  const entry = { id: user.data.user.id, client }
  created.push(entry)
  return entry
}

try {
  const settings = (await (
    await fetch(`${url}/auth/v1/settings`, { headers: { apikey: anonKey } })
  ).json()) as { disable_signup: boolean; mailer_autoconfirm: boolean }
  check('sign-ups are enabled', settings.disable_signup === false)
  check('"Confirm email" is on', settings.mailer_autoconfirm === false)

  const anon = visitor()
  for (const table of ['books', 'entries', 'v_counterparty_balances'] as const) {
    const { error } = await anon.from(table as 'books').select('*')
    check(`signed out: ${table} is refused`, error?.code === '42501', error?.code)
  }
  check('signed out: a ledger RPC is refused', !!(await anon.rpc('purge_my_account')).error)
  const planted = await anon.storage
    .from('receipts')
    .upload(`${randomUUID()}/x.png`, new Blob(['x']), { contentType: 'image/png' })
  check('signed out: receipt upload is refused', !!planted.error)
  const unknown = await requestCode(anon, `nobody-${randomUUID()}@example.com`)
  check('unknown address: no account, nothing sent', unknown.status === 'no_account', unknown.status)

  const a = await signedIn()
  const b = await signedIn()
  check('sign-in gives a working session', !(await a.client.auth.getUser()).error)

  const books = must('read books', await a.client.from('books').select('id, kind'))
  check('sign-up created both books', books.length === 2, `${books.length}`)
  const bookId = books.find((x) => x.kind === 'fie')!.id
  const person = must(
    'add person',
    await a.client.from('counterparties').insert({ book_id: bookId, name: 'Check' }).select('id').single(),
  )
  const main = must(
    'read the default account',
    await a.client.from('accounts').select('id').eq('book_id', bookId).eq('system_key', 'default').single(),
  )
  const category = await a.client
    .from('categories')
    .insert({ book_id: bookId, name: 'Check', direction: 'expense' } as never)
  check('adding a category creates its account', !category.error, category.error?.message)
  const entryId = await recordLend(a.client, {
    bookId,
    amountMinor: 100n,
    currency: 'EUR',
    date: new Date().toISOString().slice(0, 10),
    description: 'hosted check',
    counterpartyId: person.id,
    accountId: main.id,
  })
  check('a ledger RPC records an entry', !!entryId)
  const denied = await a.client.from('accounts').update({ name: 'x' }).eq('id', main.id)
  check('signed in: writing accounts is refused', denied.error?.code === '42501')

  const path = `${a.id}/${entryId}.png`
  const files = a.client.storage.from('receipts')
  const upload = await files.upload(path, new Blob(['png'], { type: 'image/png' }), {
    contentType: 'image/png',
  })
  check('receipt upload', !upload.error, upload.error?.message)
  const download = await files.download(path)
  check('receipt download', !download.error && (await download.data!.text()) === 'png')
  const attached = await a.client
    .from('attachments')
    .insert({ entry_id: entryId, storage_path: path, mime: 'image/png' })
  check('attach the receipt', !attached.error, attached.error?.message)
  await files.remove([path])
  check('an attached receipt cannot be removed', !(await files.download(path)).error)
  check(
    "another user cannot read it",
    !!(await b.client.storage.from('receipts').download(path)).error,
  )

  for (const user of [a, b]) {
    await purgeAccount(user.client)
    const gone = await admin.auth.admin.getUserById(user.id)
    check('account deletion removes the user', !!gone.error)
  }
  const left = await admin.storage.from('receipts').list(a.id)
  check('account deletion removes the receipts', !left.error && left.data!.length === 0)
} catch (error) {
  failures++
  console.log(`FAIL  stopped: ${(error as Error).message}`)
  // Leave nothing behind, whatever stopped the run.
  for (const user of created) await purgeAccount(user.client).catch(() => {})
}

console.log(failures ? `${failures} failed` : 'all passed')
process.exit(failures ? 1 : 0)
