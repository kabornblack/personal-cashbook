// User A must not read or write anything belonging to user B.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordOpeningBalance,
  recordRepayment,
  recordWriteOff,
  editEntry,
  reverseEntry,
} from '../src/lib/ledger/index.ts'
import {
  admin,
  anonClient,
  createBook,
  createUser,
  must,
  pool,
  type TestBook,
  transaction,
  uploadReceipt,
  type User,
} from './helpers.ts'

const TABLES = [
  'profiles', 'books', 'counterparties', 'accounts', 'categories',
  'entries', 'postings', 'attachments', 'lent_items',
] as const
const VIEWS = ['v_account_balances', 'v_counterparty_balances', 'v_cashbook_year_summary'] as const

let a: User
let b: User
let bookA: TestBook
let bookB: TestBook
let entryB: string
let snapshotB: string

/** Everything B owns, read with the service role (bypasses RLS). */
async function snapshot() {
  const parts = await Promise.all([
    admin.from('profiles').select('*').eq('id', b.id),
    admin.from('books').select('*').eq('owner_id', b.id),
    admin.from('counterparties').select('*').eq('book_id', bookB.id).order('id'),
    admin.from('accounts').select('*').eq('book_id', bookB.id).order('id'),
    admin.from('categories').select('*').eq('book_id', bookB.id).order('id'),
    admin.from('entries').select('*').eq('book_id', bookB.id).order('id'),
    admin.from('postings').select('*').eq('book_id', bookB.id).order('id'),
    admin.from('attachments').select('*').eq('entry_id', entryB),
    admin.from('lent_items').select('*').eq('book_id', bookB.id),
  ])
  return JSON.stringify(parts.map((part) => must<unknown>(part)))
}

const common = (book: TestBook) => ({
  bookId: book.id,
  amountMinor: 1_000n,
  currency: 'EUR',
  date: '2026-07-01',
  description: 'private',
  accountId: book.defaultAccount,
})

async function populate(user: User, book: TestBook) {
  const entry = await recordLend(user.client, { ...common(book), counterpartyId: book.tom.id })
  await recordMoneyIn(user.client, { ...common(book), categoryId: book.incomeCategory })
  const path = await uploadReceipt(user, entry)
  must(
    await user.client
      .from('attachments')
      .insert({ entry_id: entry, storage_path: path, mime: 'image/png' }),
  )
  must(
    await user.client.from('lent_items').insert({
      book_id: book.id,
      counterparty_id: book.tom.id,
      name: 'Drill',
      lent_on: '2026-07-01',
    }),
  )
  return entry
}

beforeAll(async () => {
  ;[a, b] = await Promise.all([createUser(), createUser()])
  bookA = await createBook(a)
  bookB = await createBook(b)
  await populate(a, bookA)
  entryB = await populate(b, bookB)
  snapshotB = await snapshot()
})

afterAll(() => pool.end())

describe('structure', () => {
  it('has RLS on every table and security_invoker on every view', async () => {
    const { rows } = await pool.query(
      `select relname, relkind, relrowsecurity, reloptions from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'v')
        order by relname`,
    )
    const tables = rows.filter((r) => r.relkind === 'r')
    const views = rows.filter((r) => r.relkind === 'v')
    expect(tables.map((r) => r.relname).sort()).toEqual([...TABLES].sort())
    expect(tables.every((r) => r.relrowsecurity)).toBe(true)
    expect(views.map((r) => r.relname).sort()).toEqual([...VIEWS].sort())
    for (const view of views) expect(view.reloptions).toContain('security_invoker=true')
  })

  it('gives signed-out visitors nothing', async () => {
    const anon = anonClient()
    for (const name of [...TABLES, ...VIEWS]) {
      const { data, error } = await anon.from(name as 'books').select('*')
      expect(error?.code, name).toBe('42501')
      expect(data).toBeNull()
    }
    await expect(reverseEntry(anon, entryB)).rejects.toThrow(/permission denied/)
  })
})

describe('reading', () => {
  it('shows A only their own rows in every table and view', async () => {
    const secrets = [b.id, bookB.id, bookB.tom.id, bookB.tom.accountId, bookB.defaultAccount, entryB]
    for (const name of [...TABLES, ...VIEWS]) {
      const mine = must(await a.client.from(name as 'books').select('*'))
      expect(mine.length, `${name}: A should see their own rows`).toBeGreaterThan(0)
      const text = JSON.stringify(mine)
      for (const secret of secrets) expect(text, name).not.toContain(secret)
    }
  })

  it("returns nothing when A asks for B's rows by id", async () => {
    const empty = [
      await a.client.from('profiles').select('*').eq('id', b.id),
      await a.client.from('books').select('*').eq('id', bookB.id),
      await a.client.from('counterparties').select('*').eq('book_id', bookB.id),
      await a.client.from('accounts').select('*').eq('book_id', bookB.id),
      await a.client.from('categories').select('*').eq('book_id', bookB.id),
      await a.client.from('entries').select('*').eq('id', entryB),
      await a.client.from('postings').select('*').eq('entry_id', entryB),
      await a.client.from('attachments').select('*').eq('entry_id', entryB),
      await a.client.from('lent_items').select('*').eq('book_id', bookB.id),
      await a.client.from('v_account_balances').select('*').eq('book_id', bookB.id),
      await a.client.from('v_counterparty_balances').select('*').eq('book_id', bookB.id),
      await a.client.from('v_cashbook_year_summary').select('*').eq('book_id', bookB.id),
    ]
    for (const result of empty) expect(must<unknown>(result)).toEqual([])
  })

  it("does not leak B's rows through joins", async () => {
    const embedded = must(
      await a.client.from('books').select('id, entries(id, postings(id)), counterparties(id)'),
    )
    // Exactly A's books: the two from sign-up and the test's own.
    const own = must(await admin.from('books').select('id').eq('owner_id', a.id))
    expect(own).toHaveLength(3)
    expect(embedded.map((r) => r.id).sort()).toEqual(own.map((r) => r.id).sort())
    expect(JSON.stringify(embedded)).not.toContain(entryB)

    const { rows } = await transaction(
      (q) =>
        q(
          `select p.id from public.postings p
             full join public.entries e on e.id = p.entry_id
             full join public.books bk on bk.id = e.book_id
             full join public.accounts ac on ac.id = p.account_id
            where bk.id = $1 or e.book_id = $1 or p.book_id = $1 or ac.book_id = $1`,
          [bookB.id],
        ),
      a.id,
    )
    expect(rows).toEqual([])
  })
})

describe('writing', () => {
  afterAll(async () => {
    // Whatever the attempts above returned, B's data is byte-for-byte unchanged.
    expect(await snapshot()).toBe(snapshotB)
  })

  it("rejects inserts into B's book in every table", async () => {
    const attempts = {
      profiles: a.client.from('profiles').insert({ id: b.id, display_name: 'x' }),
      books: a.client
        .from('books')
        .insert({ owner_id: b.id, kind: 'personal', name: 'x', base_currency: 'EUR' }),
      counterparties: a.client.from('counterparties').insert({ book_id: bookB.id, name: 'x' }),
      accounts: a.client.from('accounts').insert({ book_id: bookB.id, kind: 'asset', name: 'x' }),
      categories: a.client.from('categories').insert({
        book_id: bookB.id,
        name: 'x',
        direction: 'income',
        account_id: bookB.incomeAccount,
        account_kind: 'income',
      }),
      entries: a.client.from('entries').insert({
        book_id: bookB.id,
        entry_date: '2026-07-01',
        description: 'x',
        kind: 'transfer',
        created_by: a.id,
      }),
      postings: a.client.from('postings').insert({
        entry_id: entryB,
        account_id: bookB.defaultAccount,
        book_id: bookB.id,
        amount_minor: 1,
        currency: 'EUR',
      }),
      attachments: a.client
        .from('attachments')
        .insert({ entry_id: entryB, storage_path: `x/${entryB}`, mime: 'image/png' }),
      lent_items: a.client.from('lent_items').insert({
        book_id: bookB.id,
        counterparty_id: bookB.tom.id,
        name: 'x',
        lent_on: '2026-07-01',
      }),
    }
    for (const [table, attempt] of Object.entries(attempts)) {
      const { error } = await attempt
      expect(error?.code, table).toBe('42501')
    }
  })

  it("cannot update or delete B's rows", async () => {
    // RLS hides the rows, so these either match nothing or are not permitted.
    const results = [
      await a.client.from('profiles').update({ display_name: 'x' }).eq('id', b.id).select(),
      await a.client.from('books').update({ name: 'x' }).eq('id', bookB.id).select(),
      await a.client.from('books').delete().eq('id', bookB.id).select(),
      await a.client.from('counterparties').update({ name: 'x' }).eq('id', bookB.tom.id).select(),
      await a.client.from('counterparties').delete().eq('id', bookB.tom.id).select(),
      await a.client.from('accounts').update({ name: 'x' }).eq('id', bookB.defaultAccount).select(),
      await a.client.from('accounts').delete().eq('id', bookB.bank).select(),
      await a.client.from('categories').update({ name: 'x' }).eq('book_id', bookB.id).select(),
      await a.client.from('categories').delete().eq('book_id', bookB.id).select(),
      await a.client.from('entries').update({ reversed_by: null }).eq('id', entryB).select(),
      await a.client.from('entries').delete().eq('id', entryB).select(),
      await a.client.from('postings').update({ amount_minor: 1 }).eq('entry_id', entryB).select(),
      await a.client.from('postings').delete().eq('entry_id', entryB).select(),
      await a.client.from('attachments').delete().eq('entry_id', entryB).select(),
      await a.client.from('lent_items').update({ name: 'x' }).eq('book_id', bookB.id).select(),
      await a.client.from('lent_items').delete().eq('book_id', bookB.id).select(),
    ]
    for (const { data, error } of results) {
      if (error) expect(error.code).toBe('42501')
      else expect(data).toEqual([])
    }
  })

  it('cannot hand a row of their own to B, or move it into B’s book', async () => {
    const attempts = [
      await a.client.from('books').update({ owner_id: b.id }).eq('id', bookA.id),
      await a.client.from('lent_items').update({ book_id: bookB.id }).eq('book_id', bookA.id),
    ]
    for (const { error } of attempts) expect(error).not.toBeNull()
  })

  it("rejects every ledger function aimed at B's data", async () => {
    const calls = [
      recordMoneyIn(a.client, { ...common(bookB), categoryId: bookB.incomeCategory }),
      recordMoneyOut(a.client, { ...common(bookB), categoryId: bookB.expenseCategory }),
      recordLend(a.client, { ...common(bookB), counterpartyId: bookB.tom.id }),
      recordBorrow(a.client, { ...common(bookB), counterpartyId: bookB.tom.id }),
      recordRepayment(a.client, {
        ...common(bookB),
        counterpartyId: bookB.tom.id,
        direction: 'in',
      }),
      reverseEntry(a.client, entryB),
      recordOpeningBalance(a.client, {
        ...common(bookB),
        counterpartyId: bookB.tom.id,
        direction: 'owed_to_you',
      }),
      recordWriteOff(a.client, { ...common(bookB), counterpartyId: bookB.tom.id }),
      editEntry(a.client, entryB, {
        ...common(bookA),
        type: 'lend',
        counterpartyId: bookA.tom.id,
      }),
      // A's own book, but one of B's ids smuggled in
      recordMoneyIn(a.client, { ...common(bookA), categoryId: bookB.incomeCategory }),
      recordMoneyOut(a.client, {
        ...common(bookA),
        categoryId: bookA.expenseCategory,
        counterpartyId: bookB.tom.id,
      }),
      recordLend(a.client, { ...common(bookA), counterpartyId: bookB.tom.id }),
      recordLend(a.client, {
        ...common(bookA),
        counterpartyId: bookA.tom.id,
        accountId: bookB.defaultAccount,
      }),
    ]
    const results = await Promise.allSettled(calls)
    expect(results.map((r) => r.status)).toEqual(calls.map(() => 'rejected'))
  })

  // Foreign key checks ignore RLS; the composite (…, book_id) keys must stop these.
  it("cannot make A's own rows reference B's rows", async () => {
    const attempts = [
      // Users cannot write accounts at all; this checks the key behind that.
      await admin
        .from('accounts')
        .insert({ book_id: bookA.id, kind: 'asset', name: 'x', counterparty_id: bookB.tom.id }),
      await a.client.from('categories').insert({
        book_id: bookA.id,
        name: 'x',
        direction: 'income',
        account_id: bookB.incomeAccount,
        account_kind: 'income',
      }),
      await a.client.from('lent_items').insert({
        book_id: bookA.id,
        counterparty_id: bookB.tom.id,
        name: 'x',
        lent_on: '2026-07-01',
      }),
      await admin.from('entries').insert({
        book_id: bookA.id,
        entry_date: '2026-07-01',
        description: 'x',
        kind: 'lend',
        counterparty_id: bookB.tom.id,
        created_by: a.id,
      }),
      await admin.from('entries').insert({
        book_id: bookA.id,
        entry_date: '2026-07-01',
        description: 'x',
        kind: 'transfer',
        reverses: entryB,
        created_by: a.id,
      }),
    ]
    for (const { error } of attempts) expect(error?.code).toBe('23503')

    const posting = transaction(async (q) => {
      const { rows } = await q(
        `insert into public.entries (book_id, entry_date, description, kind, created_by)
         values ($1, '2026-07-01', 'x', 'transfer', $2) returning id`,
        [bookA.id, a.id],
      )
      await q(
        `insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
         values ($1, $2, $3, 1, 'EUR')`,
        [rows[0].id, bookB.defaultAccount, bookA.id],
      )
    })
    await expect(posting).rejects.toThrow(/foreign key/)
  })
})
