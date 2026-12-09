// One block per amendment in CLAUDE.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { purgeAccount } from '../src/lib/account.ts'
import {
  editEntry,
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordOpeningBalance,
  recordRepayment,
  recordWriteOff,
  reverseEntry,
} from '../src/lib/ledger/index.ts'
import { fetchPeople, fetchYearSummaries } from '../src/lib/reports.ts'
import {
  admin,
  anonClient,
  createBook,
  createUser,
  entryById,
  insertPosting,
  must,
  pool,
  postingsOf,
  type TestBook,
  transaction,
  uploadReceipt,
  type User,
} from './helpers.ts'

let user: User
let book: TestBook

beforeAll(async () => {
  user = await createUser()
  book = await createBook(user)
})

const today = () => {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const args = (b: TestBook, amountMinor: bigint, date = '2026-04-10') => ({
  bookId: b.id,
  amountMinor,
  currency: 'EUR',
  date,
  description: 'x',
  accountId: b.defaultAccount,
})

const lines = async (u: User, id: string) =>
  (await postingsOf(u.client, id)).map((p) => [p.accountId, p.amount])

/** The person's EUR balance, 0n when nothing is recorded. */
async function owed(counterpartyId: string): Promise<bigint> {
  const { rows } = await pool.query(
    `select balance_minor::text v from v_counterparty_balances
      where counterparty_id = $1 and currency = 'EUR'`,
    [counterpartyId],
  )
  return BigInt(rows[0]?.v ?? 0)
}

const defaultBalance = async (b: TestBook) => {
  const { rows } = await pool.query(
    'select coalesce(sum(amount_minor), 0)::text v from postings where account_id = any($1)',
    [[b.defaultAccount, b.bank]],
  )
  return BigInt(rows[0].v)
}

const systemAccount = async (b: TestBook, key: string) =>
  must(
    await admin.from('accounts').select('id').eq('book_id', b.id).eq('system_key', key).single(),
  ).id

const entryCount = async (bookId: string) =>
  (await pool.query('select count(*)::int n from entries where book_id = $1', [bookId])).rows[0].n

// ---------------------------------------------------------------------------
describe('A. write path lockdown', () => {
  let entry: string
  beforeAll(async () => {
    entry = await recordLend(user.client, { ...args(book, 100n), counterpartyId: book.tom.id })
  })

  it('refuses every direct write to entries and postings by a signed-in user', async () => {
    const attempts = [
      await user.client.from('entries').insert({
        book_id: book.id,
        entry_date: '2026-04-10',
        description: 'x',
        kind: 'lend',
        counterparty_id: book.tom.id,
        created_by: user.id,
      }),
      await user.client.from('entries').update({ reversed_by: entry }).eq('id', entry),
      await user.client.from('entries').delete().eq('id', entry),
      await user.client.from('postings').insert({
        entry_id: entry,
        account_id: book.incomeAccount,
        book_id: book.id,
        amount_minor: 1,
        currency: 'EUR',
      }),
      await user.client.from('postings').update({ amount_minor: 1 }).eq('entry_id', entry),
      await user.client.from('postings').delete().eq('entry_id', entry),
    ]
    expect(attempts.map((a) => a.error?.code)).toEqual(attempts.map(() => '42501'))
    // Reads still work, through RLS.
    expect(await postingsOf(user.client, entry)).toHaveLength(2)
  })

  it('exposes no private helper to signed-in users', async () => {
    await expect(
      transaction((q) => q('select ledger_private.assert_shape($1)', [entry]), user.id),
    ).rejects.toThrow(/permission denied/)
  })

  it('lets anon execute no function, and keeps definer functions pinned', async () => {
    const { rows } = await pool.query(
      `select p.oid::regprocedure::text as name, p.prosecdef, p.proconfig,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              p.prorettype = 'trigger'::regtype as is_trigger
         from pg_proc p
        where p.pronamespace in ('public'::regnamespace, 'ledger_private'::regnamespace)`,
    )
    expect(rows.filter((r) => r.anon && !r.is_trigger)).toEqual([])
    for (const r of rows.filter((x) => x.prosecdef)) {
      expect(r.proconfig, r.name).toContain('search_path=""')
    }
  })

  // Postings that do not mean what the entry says, written by the owner and then
  // put to the same check every RPC runs.
  it.each([
    ['lend', 'incomeAccount', 'defaultAccount'],
    ['lend', 'defaultAccount', 'tomAccount'],
    ['borrow', 'tomAccount', 'defaultAccount'],
    ['money_in', 'defaultAccount', 'tomAccount'],
    ['money_out', 'writeOff', 'defaultAccount'],
    ['transfer', 'defaultAccount', 'defaultAccount'],
    ['adjustment', 'expenseAccount', 'tomAccount'],
  ] as const)('rejects a %s entry shaped %s / %s', async (kind, debit, credit) => {
    const id = { ...book, tomAccount: book.tom.accountId }
    const attempt = transaction(async (q) => {
      const { rows } = await q(
        `insert into entries (book_id,entry_date,description,kind,counterparty_id,created_by)
         values ($1,'2026-04-10','bad',$2,$3,$4) returning id`,
        [book.id, kind, book.tom.id, user.id],
      )
      await insertPosting(q, book, rows[0].id, id[debit], 5)
      await insertPosting(q, book, rows[0].id, id[credit], -5)
      await q('select ledger_private.assert_shape($1)', [rows[0].id])
    })
    await expect(attempt).rejects.toThrow(/do not match|one debit and one credit/)
  })

  it('refuses a category that points at the write-off account', async () => {
    for (const kind of ['expense', 'equity'] as const) {
      const { error } = await user.client.from('categories').insert({
        book_id: book.id,
        name: `Sneaky ${kind}`,
        direction: 'expense',
        account_id: book.writeOff,
        account_kind: kind,
      })
      expect(error, kind).not.toBeNull()
    }
  })

  it('keeps built-in accounts from being deleted', async () => {
    const { error } = await admin.from('accounts').delete().eq('id', book.writeOff)
    expect(error?.message).toMatch(/built-in account/)
  })
})

// ---------------------------------------------------------------------------
describe('B. new user bootstrap', () => {
  let fresh: User
  beforeAll(async () => {
    fresh = await createUser()
  })

  it('creates a profile, both books, system accounts and categories', async () => {
    const profile = must(await fresh.client.from('profiles').select('*'))
    expect(profile).toMatchObject([
      { id: fresh.id, display_name: fresh.email.split('@')[0], base_currency: 'EUR' },
    ])
    const books = must(
      await fresh.client
        .from('books')
        .select('kind, accounts(system_key), categories(direction)')
        .order('kind'),
    )
    expect(books.map((b) => b.kind)).toEqual(['personal', 'fie'])
    for (const b of books) {
      expect(b.accounts.map((a) => a.system_key).filter(Boolean).sort()).toEqual([
        'bank', 'default', 'opening_balance', 'owner_equity', 'write_off',
      ])
      expect(new Set(b.categories.map((c) => c.direction))).toEqual(new Set(['income', 'expense']))
    }
  })

  it('can record money straight away', async () => {
    const own = must(await fresh.client.from('books').select('id').eq('kind', 'fie').single())
    const main = must(
      await fresh.client
        .from('accounts')
        .select('id')
        .eq('book_id', own.id)
        .eq('system_key', 'default')
        .single(),
    )
    const category = must(
      await fresh.client
        .from('categories')
        .select('id')
        .eq('book_id', own.id)
        .eq('name', 'Sales')
        .single(),
    )
    const id = await recordMoneyIn(fresh.client, {
      bookId: own.id,
      accountId: main.id,
      categoryId: category.id,
      amountMinor: 100n,
      currency: 'EUR',
      date: today(),
      description: 'first sale',
    })
    expect(await postingsOf(fresh.client, id)).toHaveLength(2)
  })

  it('gives a book added later the same accounts, so debts can be opened and forgiven', async () => {
    const added = must(
      await admin
        .from('books')
        .insert({ owner_id: fresh.id, kind: 'fie', name: 'Second', base_currency: 'EUR' })
        .select('id')
        .single(),
    ).id
    const accounts = must(
      await fresh.client.from('accounts').select('system_key').eq('book_id', added),
    )
    expect(accounts.map((a) => a.system_key).filter(Boolean).sort()).toEqual([
      'bank', 'default', 'opening_balance', 'owner_equity', 'write_off',
    ])
    const categories = must(
      await fresh.client.from('categories').select('name').eq('book_id', added),
    )
    expect(categories.map((c) => c.name)).toContain('Sales')

    const ann = must(
      await fresh.client
        .from('counterparties')
        .insert({ book_id: added, name: 'Ann' })
        .select('id')
        .single(),
    ).id
    const debt = {
      bookId: added,
      counterpartyId: ann,
      amountMinor: 900n,
      currency: 'EUR',
      date: today(),
      description: 'old debt',
    }
    await recordOpeningBalance(fresh.client, { ...debt, direction: 'owed_to_you' })
    await recordWriteOff(fresh.client, debt)
    expect(await owed(ann)).toBe(0n)
  })

  it('gives a company book its accounts but no categories', async () => {
    must(
      await admin
        .from('books')
        .insert({ owner_id: fresh.id, kind: 'company', name: 'Co', base_currency: 'EUR' })
        .select('id'),
    )
    const rows = must(
      await fresh.client
        .from('books')
        .select('accounts(system_key), categories(name)')
        .eq('kind', 'company')
        .single(),
    )
    expect(rows.accounts).toHaveLength(5)
    expect(rows.categories).toEqual([])
  })
})

// ---------------------------------------------------------------------------
describe('C. opening balances', () => {
  it('"Tom already owes me 200": CP +200 / opening_balance -200, default account untouched', async () => {
    const b = await createBook(user)
    const id = await recordOpeningBalance(user.client, {
      ...args(b, 20_000n),
      counterpartyId: b.tom.id,
      direction: 'owed_to_you',
    })
    const opening = await systemAccount(b, 'opening_balance')
    expect(await lines(user, id)).toEqual([
      [b.tom.accountId, 20_000n],
      [opening, -20_000n],
    ])
    expect(await entryById(user.client, id)).toMatchObject({
      kind: 'adjustment',
      counterparty_id: b.tom.id,
    })
    expect(await owed(b.tom.id)).toBe(20_000n)
    expect(await defaultBalance(b)).toBe(0n)
    expect(await fetchYearSummaries(user.client, b.id, 2026)).toEqual([])
  })

  it('records a debt you already had', async () => {
    const b = await createBook(user)
    await recordOpeningBalance(user.client, {
      ...args(b, 5_000n),
      counterpartyId: b.tom.id,
      direction: 'owed_by_you',
    })
    expect(await owed(b.tom.id)).toBe(-5_000n)
    expect(await defaultBalance(b)).toBe(0n)
  })
})

// ---------------------------------------------------------------------------
describe('D. write-off', () => {
  it('posts CP -X against the write_off equity account, outside the default account and the year figures', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    await recordLend(user.client, { ...args(b, 5_000n), ...tom })
    const before = await defaultBalance(b)

    const id = await recordWriteOff(user.client, { ...args(b, 3_000n), ...tom })
    expect(await lines(user, id)).toEqual([
      [b.writeOff, 3_000n],
      [b.tom.accountId, -3_000n],
    ])
    expect((await entryById(user.client, id)).kind).toBe('adjustment')
    expect(await owed(b.tom.id)).toBe(2_000n)
    expect(await defaultBalance(b)).toBe(before)
    expect(await fetchYearSummaries(user.client, b.id, 2026)).toEqual([])
    const account = must(
      await user.client.from('accounts').select('kind, system_key').eq('id', b.writeOff).single(),
    )
    expect(account).toEqual({ kind: 'equity', system_key: 'write_off' })
  })

  it('cannot forgive more than is owed, even twice at once', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    await expect(recordWriteOff(user.client, { ...args(b, 1n), ...tom })).rejects.toThrow(
      /more than is owed/,
    )
    await recordLend(user.client, { ...args(b, 1_000n), ...tom })
    const results = await Promise.allSettled([
      recordWriteOff(user.client, { ...args(b, 1_000n), ...tom }),
      recordWriteOff(user.client, { ...args(b, 1_000n), ...tom }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await owed(b.tom.id)).toBe(0n)
  })
})

// ---------------------------------------------------------------------------
describe('E. edit', () => {
  const lent = async () => {
    const b = await createBook(user)
    const original = await recordLend(user.client, {
      ...args(b, 5_000n),
      counterpartyId: b.tom.id,
    })
    return { b, original }
  }

  it('reverses, reposts and links all three in one transaction', async () => {
    const { b, original } = await lent()
    const { reversalId, replacementId } = await editEntry(user.client, original, {
      ...args(b, 4_500n),
      type: 'lend',
      counterpartyId: b.tom.id,
      description: 'it was 45',
    })

    expect(await entryById(user.client, original)).toMatchObject({ reversed_by: reversalId })
    expect(await entryById(user.client, reversalId)).toMatchObject({ reverses: original })
    expect(await entryById(user.client, replacementId)).toMatchObject({
      replaces: original,
      reverses: null,
      description: 'it was 45',
    })
    expect(await lines(user, replacementId)).toEqual([
      [b.tom.accountId, 4_500n],
      [b.defaultAccount, -4_500n],
    ])
    expect(await owed(b.tom.id)).toBe(4_500n)
    const stamps = await pool.query(
      'select count(distinct created_xid)::int n from entries where id = any($1)',
      [[reversalId, replacementId]],
    )
    expect(stamps.rows[0].n).toBe(1)
  })

  it('can change what kind of thing it was', async () => {
    const { b, original } = await lent()
    const { replacementId } = await editEntry(user.client, original, {
      ...args(b, 5_000n),
      type: 'money_out',
      categoryId: b.expenseCategory,
    })
    expect((await entryById(user.client, replacementId)).kind).toBe('money_out')
    expect(await owed(b.tom.id)).toBe(0n)
  })

  it('changes nothing when the replacement is refused', async () => {
    const { b, original } = await lent()
    const before = await entryCount(b.id)
    await expect(
      editEntry(user.client, original, {
        ...args(b, 0n),
        type: 'lend',
        counterpartyId: b.tom.id,
      }),
    ).rejects.toThrow(/positive/)
    expect(await entryCount(b.id)).toBe(before)
    expect((await entryById(user.client, original)).reversed_by).toBeNull()
    expect(await owed(b.tom.id)).toBe(5_000n)
  })

  it('cannot edit an entry that is already reversed', async () => {
    const { b, original } = await lent()
    await reverseEntry(user.client, original)
    await expect(
      editEntry(user.client, original, { ...args(b, 1n), type: 'lend', counterpartyId: b.tom.id }),
    ).rejects.toThrow(/already reversed/)
  })
})

// ---------------------------------------------------------------------------
describe('G. period locking', () => {
  const lock = (b: TestBook, date: string | null) =>
    user.client.from('books').update({ locked_through_date: date }).eq('id', b.id)

  const sale = (b: TestBook, amount: bigint, date: string) =>
    recordMoneyIn(user.client, { ...args(b, amount, date), categoryId: b.incomeCategory })

  it('rejects entries dated on or before the lock, from any writer', async () => {
    const b = await createBook(user)
    must(await lock(b, '2025-12-31').select())
    await expect(sale(b, 1n, '2025-12-31')).rejects.toThrow(/locked through/)
    await expect(sale(b, 1n, '2025-01-01')).rejects.toThrow(/locked through/)
    await expect(sale(b, 1n, '2026-01-01')).resolves.toBeTruthy()
    await expect(
      transaction(async (q) => {
        await q(
          `insert into entries (book_id,entry_date,description,kind,created_by)
           values ($1,'2025-06-01','owner','transfer',$2)`,
          [b.id, user.id],
        )
      }),
    ).rejects.toThrow(/locked through/)
  })

  it('dates the reversal of a locked entry today and keeps the original date', async () => {
    const b = await createBook(user)
    const original = await sale(b, 7_000n, '2025-03-01')
    must(await lock(b, '2025-12-31').select())
    const lockedYear = await fetchYearSummaries(user.client, b.id, 2025)

    const reversal = await reverseEntry(user.client, original)
    expect(await entryById(user.client, reversal)).toMatchObject({
      entry_date: today(),
      reverses: original,
      note: 'Original entry dated 2025-03-01, in a locked period.',
    })
    // The closed year is exactly as it was; the correction lands in this year.
    expect(await fetchYearSummaries(user.client, b.id, 2025)).toEqual(lockedYear)
    const current = await fetchYearSummaries(user.client, b.id, new Date().getFullYear())
    expect(current[0]?.incomeMinor).toBe(-7_000n)
  })

  it('still uses the original date when it is not locked', async () => {
    const b = await createBook(user)
    must(await lock(b, '2024-12-31').select())
    const original = await sale(b, 1n, '2025-03-01')
    const reversal = await reverseEntry(user.client, original)
    expect(await entryById(user.client, reversal)).toMatchObject({
      entry_date: '2025-03-01',
      note: null,
    })
  })

  it('edits a locked entry only with a replacement dated outside the lock', async () => {
    const b = await createBook(user)
    const original = await sale(b, 100n, '2025-03-01')
    must(await lock(b, '2025-12-31').select())
    const replacement = {
      ...args(b, 90n, '2025-03-01'),
      type: 'money_in' as const,
      categoryId: b.incomeCategory,
    }

    await expect(editEntry(user.client, original, replacement)).rejects.toThrow(/locked through/)
    expect((await entryById(user.client, original)).reversed_by).toBeNull()

    const { reversalId } = await editEntry(user.client, original, {
      ...replacement,
      date: today(),
    })
    expect((await entryById(user.client, reversalId)).entry_date).toBe(today())
  })

  const figures = async (b: TestBook, year: number) => {
    const [row] = await fetchYearSummaries(user.client, b.id, year)
    return [row?.incomeMinor, row?.priorPeriodIncomeMinor, row?.priorPeriodNetMinor]
  }
  const thisYear = new Date().getFullYear()

  it('separates corrections to a locked year from the year they are posted in', async () => {
    const b = await createBook(user)
    const original = await sale(b, 100n, '2025-03-01')
    await sale(b, 1_000n, today())
    must(await lock(b, '2025-12-31').select())
    const fix = { type: 'money_in' as const, categoryId: b.incomeCategory }

    const { replacementId } = await editEntry(user.client, original, {
      ...args(b, 90n, today()),
      ...fix,
    })
    // This year: 1000 of its own, and -100 + 90 correcting 2025.
    expect(await figures(b, thisYear)).toEqual([990n, -10n, -10n])
    expect(await figures(b, 2025)).toEqual([100n, 0n, 0n])

    // Correcting the correction is still a correction to 2025.
    await editEntry(user.client, replacementId, { ...args(b, 80n, today()), ...fix })
    expect(await figures(b, thisYear)).toEqual([980n, -20n, -20n])
  })

  it('counts an expense correction, and a deletion, as prior-period', async () => {
    const b = await createBook(user)
    const fuel = await recordMoneyOut(user.client, {
      ...args(b, 300n, '2025-03-01'),
      categoryId: b.expenseCategory,
    })
    must(await lock(b, '2025-12-31').select())
    await reverseEntry(user.client, fuel)
    const [row] = await fetchYearSummaries(user.client, b.id, thisYear)
    expect(row).toMatchObject({
      expenseMinor: -300n,
      priorPeriodExpenseMinor: -300n,
      priorPeriodIncomeMinor: 0n,
      priorPeriodNetMinor: 300n,
    })
  })

  it('does not call an ordinary correction prior-period, even one that moves a date', async () => {
    const b = await createBook(user)
    const fix = { type: 'money_in' as const, categoryId: b.incomeCategory }
    const sameYear = await sale(b, 100n, '2025-03-01')
    await editEntry(user.client, sameYear, { ...args(b, 90n, '2025-03-02'), ...fix })
    expect(await figures(b, 2025)).toEqual([90n, 0n, 0n])

    // Entered in the wrong year while that year was open: it simply moves.
    const wrongDate = await sale(b, 50n, '2025-05-01')
    await editEntry(user.client, wrongDate, { ...args(b, 50n, '2026-05-01'), ...fix })
    expect(await figures(b, 2025)).toEqual([90n, 0n, 0n])
    expect(await figures(b, 2026)).toEqual([50n, 0n, 0n])
  })

  it('treats a reversal deliberately dated in a later year as prior-period', async () => {
    const b = await createBook(user)
    const original = await sale(b, 40n, '2025-03-01')
    await reverseEntry(user.client, original, { date: '2026-02-01' })
    expect(await figures(b, 2026)).toEqual([-40n, -40n, -40n])
  })

  it('cannot lock today or the future', async () => {
    const b = await createBook(user)
    for (const date of [today(), '2999-12-31']) {
      const { error } = await lock(b, date)
      expect(error?.message).toMatch(/before today/)
    }
  })
})

// ---------------------------------------------------------------------------
describe('I. receipt storage', () => {
  let other: User
  let entry: string
  let path: string
  beforeAll(async () => {
    other = await createUser()
    const b = await createBook(user)
    entry = await recordLend(user.client, { ...args(b, 1n), counterpartyId: b.tom.id })
    path = await uploadReceipt(user)
  })

  const attach = (storagePath: string) =>
    user.client
      .from('attachments')
      .insert({ entry_id: entry, storage_path: storagePath, mime: 'image/png' })

  it('is a private bucket', async () => {
    const { rows } = await pool.query(`select public from storage.buckets where id = 'receipts'`)
    expect(rows).toEqual([{ public: false }])
  })

  it("keeps one user out of another's folder", async () => {
    const files = other.client.storage.from('receipts')
    expect((await files.download(path)).error).not.toBeNull()
    expect((await files.createSignedUrl(path, 60)).error).not.toBeNull()
    expect((await files.list(user.id)).data).toEqual([])
    await files.remove([path])
    const upload = await files.upload(`${user.id}/planted.png`, new Blob(['x']), {
      contentType: 'image/png',
    })
    expect(upload.error).not.toBeNull()
    expect((await anonClient().storage.from('receipts').download(path)).error).not.toBeNull()
    expect((await user.client.storage.from('receipts').download(path)).error).toBeNull()
  })

  it("only attaches an existing file from the owner's own folder", async () => {
    const theirs = await uploadReceipt(other)
    for (const bad of [theirs, `${user.id}/not-uploaded.png`, 'loose.png']) {
      const { error } = await attach(bad)
      expect(error?.code, bad).toBe('23514')
    }
    expect((await attach(path)).error).toBeNull()
  })

  it('cannot remove or overwrite a file an attachment points at', async () => {
    const files = user.client.storage.from('receipts')
    await files.remove([path])
    const overwrite = await files.upload(path, new Blob(['changed']), {
      contentType: 'image/png',
      upsert: true,
    })
    expect(overwrite.error).not.toBeNull()
    expect(await (await files.download(path)).data!.text()).toBe('png')
  })
})

// ---------------------------------------------------------------------------
describe('H. account purge', () => {
  const rowsOf = async (ownerId: string, bookIds: string[]) => {
    const { rows } = await pool.query(
      `select
         (select count(*) from auth.users where id = $1)::int as users,
         (select count(*) from profiles where id = $1)::int as profiles,
         (select count(*) from books where owner_id = $1)::int as books,
         (select count(*) from accounts where book_id = any($2))::int as accounts,
         (select count(*) from categories where book_id = any($2))::int as categories,
         (select count(*) from counterparties where book_id = any($2))::int as counterparties,
         (select count(*) from entries where book_id = any($2))::int as entries,
         (select count(*) from postings where book_id = any($2))::int as postings,
         (select count(*) from attachments a join entries e on e.id = a.entry_id
           where e.book_id = any($2))::int as attachments,
         (select count(*) from lent_items where book_id = any($2))::int as items,
         (select count(*) from storage.objects where bucket_id = 'receipts'
            and split_part(name, '/', 1) = $1::text)::int as files`,
      [ownerId, bookIds],
    )
    return rows[0] as Record<string, number>
  }

  async function populated(fetchImpl?: typeof fetch) {
    const u = await createUser(fetchImpl)
    const b = await createBook(u)
    const tom = { counterpartyId: b.tom.id }
    const lend = await recordLend(u.client, { ...args(b, 500n), ...tom })
    await recordRepayment(u.client, { ...args(b, 100n), ...tom, direction: 'in' })
    await editEntry(u.client, lend, { ...args(b, 400n), ...tom, type: 'lend' })
    const path = await uploadReceipt(u, 'nested/receipt')
    must(
      await u.client
        .from('attachments')
        .insert({ entry_id: lend, storage_path: path, mime: 'image/png' }),
    )
    must(
      await u.client.from('lent_items').insert({
        book_id: b.id,
        counterparty_id: b.tom.id,
        name: 'Ladder',
        lent_on: '2026-01-01',
      }),
    )
    const books = must(await u.client.from('books').select('id')).map((r) => r.id)
    return { u, b, books, lend }
  }

  it('removes everything of the caller and nothing of anyone else', async () => {
    const [mine, theirs] = [await populated(), await populated()]
    const before = await rowsOf(theirs.u.id, theirs.books)
    expect(Object.values(before).every((n) => n > 0)).toBe(true)

    await purgeAccount(mine.u.client)

    const after = await rowsOf(mine.u.id, mine.books)
    expect(Object.entries(after).filter(([, n]) => n !== 0)).toEqual([])
    expect(await rowsOf(theirs.u.id, theirs.books)).toEqual(before)
  })

  // Each place the network can fail, including after the server has finished.
  it.each([
    ['removing attachment rows', 'DELETE', '/rest/v1/attachments', 'before'],
    ['listing receipts', 'POST', '/storage/v1/object/list/', 'before'],
    ['removing receipts', 'DELETE', '/storage/v1/object/receipts', 'before'],
    ['calling the purge', 'POST', '/rpc/purge_my_account', 'before'],
    ['hearing back from the purge', 'POST', '/rpc/purge_my_account', 'after'],
  ])('completes on a second run after failing while %s', async (_, method, path, when) => {
    let armed = false
    let failed = 0
    const flaky: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (armed && init?.method === method && url.includes(path)) {
        armed = false
        failed++
        if (when === 'after') await fetch(input, init)
        throw new TypeError('network down')
      }
      return fetch(input, init)
    }
    const { u, books } = await populated(flaky)

    armed = true
    await expect(purgeAccount(u.client)).rejects.toBeTruthy()
    expect(failed).toBe(1)

    await purgeAccount(u.client)
    const after = await rowsOf(u.id, books)
    expect(Object.entries(after).filter(([, n]) => n !== 0)).toEqual([])
    expect((await u.client.auth.getSession()).data.session).toBeNull()
  })

  it('refuses while receipt files remain', async () => {
    const { u, books } = await populated()
    const { error } = await u.client.rpc('purge_my_account')
    expect(error?.message).toMatch(/remove the receipt files/)
    expect((await rowsOf(u.id, books)).entries).toBeGreaterThan(0)
  })

  it('cannot be called signed out, or aimed at someone else', async () => {
    expect((await anonClient().rpc('purge_my_account')).error?.code).toBe('42501')
    const { error } = await admin.rpc('purge_my_account')
    expect(error).not.toBeNull()
    const { rows } = await pool.query(
      `select pronargs from pg_proc where proname = 'purge_my_account'`,
    )
    expect(rows).toEqual([{ pronargs: 0 }])
  })

  it('gives the purge flag no power outside the function', async () => {
    const { u, lend } = await populated()
    const withFlag = (flag: string, userId?: string) =>
      transaction(async (q) => {
        await q(`select set_config('cashbook.purge_owner', $1, true)`, [flag])
        await q('delete from postings where entry_id = $1', [lend])
      }, userId)
    // A signed-in user setting the flag still has no DELETE privilege.
    await expect(withFlag(u.id, u.id)).rejects.toThrow(/permission denied/)
    // The flag for one owner unlocks nothing of another's.
    await expect(withFlag(user.id)).rejects.toThrow(/append-only/)
    // And it never permits UPDATE.
    await expect(
      transaction(async (q) => {
        await q(`select set_config('cashbook.purge_owner', $1, true)`, [u.id])
        await q('update postings set amount_minor = 1 where entry_id = $1', [lend])
      }),
    ).rejects.toThrow(/append-only/)
  })
})

// ---------------------------------------------------------------------------
describe('J. people with no balance are still listed', () => {
  it('lists everyone, with or without postings', async () => {
    const u = await createUser()
    const b = await createBook(u) // has Tom
    const mari = await b.counterparty('Mari')
    await recordLend(u.client, { ...args(b, 300n), counterpartyId: mari.id })
    const gone = await b.counterparty('Gone')
    must(
      await u.client
        .from('counterparties')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', gone.id)
        .select(),
    )

    expect((await fetchPeople(u.client)).map((p) => [p.name, p.balances])).toEqual([
      ['Mari', [{ currency: 'EUR', balanceMinor: 300n }]],
      ['Tom', []],
    ])
    // The view itself still has no row for Tom, by design.
    const view = must(await u.client.from('v_counterparty_balances').select('name'))
    expect(view.map((r) => r.name)).toEqual(['Mari'])
  })
})

// ---------------------------------------------------------------------------
describe('source document reference', () => {
  const ref = async (id: string) => (await entryById(user.client, id)).source_doc_ref

  it('is stored by every record function, and blank means none', async () => {
    const b = await createBook(user)
    const common = { ...args(b, 100n), sourceDocRef: '  Receipt 7 ' }
    const tom = { ...common, counterpartyId: b.tom.id }
    const ids = [
      await recordMoneyIn(user.client, { ...common, categoryId: b.incomeCategory }),
      await recordMoneyOut(user.client, { ...common, categoryId: b.expenseCategory }),
      await recordLend(user.client, tom),
      await recordRepayment(user.client, { ...tom, direction: 'in' }),
      await recordBorrow(user.client, tom),
      // Twice the amount, so that something is left to write off.
      await recordOpeningBalance(user.client, {
        ...tom,
        amountMinor: 200n,
        direction: 'owed_to_you',
      }),
      await recordWriteOff(user.client, tom),
    ]
    for (const id of ids) expect(await ref(id)).toBe('Receipt 7')
    expect(await ref(await recordLend(user.client, { ...tom, sourceDocRef: ' ' }))).toBeNull()
  })

  it('follows a reversal unless another is named, and can be changed by an edit', async () => {
    const b = await createBook(user)
    const lent = { ...args(b, 100n), counterpartyId: b.tom.id, sourceDocRef: 'Contract 1' }

    const first = await recordLend(user.client, lent)
    expect(await ref(await reverseEntry(user.client, first))).toBe('Contract 1')

    const second = await recordLend(user.client, lent)
    const named = await reverseEntry(user.client, second, { sourceDocRef: 'Credit note 2' })
    expect(await ref(named)).toBe('Credit note 2')

    const third = await recordLend(user.client, lent)
    const { reversalId, replacementId } = await editEntry(user.client, third, {
      ...lent,
      type: 'lend',
      sourceDocRef: 'Contract 1b',
    })
    expect(await ref(reversalId)).toBe('Contract 1')
    expect(await ref(replacementId)).toBe('Contract 1b')
    expect(await ref(third)).toBe('Contract 1')
  })

  it('cannot be changed afterwards, even by the database owner', async () => {
    const id = await recordLend(user.client, {
      ...args(book, 1n),
      counterpartyId: book.tom.id,
    })
    await expect(
      pool.query(`update entries set source_doc_ref = 'later' where id = $1`, [id]),
    ).rejects.toThrow(/only permitted change/)
  })
})

// ---------------------------------------------------------------------------
describe('entry numbers', () => {
  const numbers = async (bookId: string) =>
    (
      await pool.query(
        'select entry_number::int n from entries where book_id = $1 order by entry_number',
        [bookId],
      )
    ).rows.map((r) => r.n as number)
  const counter = async (bookId: string) =>
    (await pool.query('select last_entry_number::int n from books where id = $1', [bookId]))
      .rows[0].n as number
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
  const numberOf = async (id: string) => (await entryById(user.client, id)).entry_number

  it('counts from 1 in each book, and numbers reversals and replacements too', async () => {
    const [b, other] = [await createBook(user), await createBook(user)]
    const lent = { ...args(b, 100n), counterpartyId: b.tom.id }
    const first = await recordLend(user.client, lent)
    const reversal = await reverseEntry(user.client, first)
    const second = await recordLend(user.client, lent)
    const { reversalId, replacementId } = await editEntry(user.client, second, {
      ...lent,
      type: 'lend',
    })
    const ids = [first, reversal, second, reversalId, replacementId]
    expect(await Promise.all(ids.map(numberOf))).toEqual(upTo(5))
    expect(await counter(b.id)).toBe(5)

    await recordLend(user.client, { ...args(other, 1n), counterpartyId: other.tom.id })
    expect(await numbers(other.id)).toEqual([1])
  })

  it('numbers in the order recorded, not by entry date', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    await recordLend(user.client, { ...args(b, 1n, '2026-06-01'), ...tom })
    const backdated = await recordLend(user.client, { ...args(b, 1n, '2026-01-01'), ...tom })
    expect(await numberOf(backdated)).toBe(2)
  })

  it('leaves no gap when a write is refused or rolled back', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    const first = await recordLend(user.client, { ...args(b, 100n), ...tom })
    await expect(recordWriteOff(user.client, { ...args(b, 101n), ...tom })).rejects.toThrow()
    await expect(
      editEntry(user.client, first, { ...args(b, 0n), ...tom, type: 'lend' }),
    ).rejects.toThrow()
    // Numbered on insert, then rejected at COMMIT for having no postings.
    await expect(
      transaction(async (q) => {
        await q(
          `insert into entries (book_id,entry_date,description,kind,created_by)
           values ($1,'2026-04-10','no postings','transfer',$2)`,
          [b.id, user.id],
        )
      }),
    ).rejects.toThrow()
    await recordLend(user.client, { ...args(b, 1n), ...tom })
    expect(await numbers(b.id)).toEqual([1, 2])
    expect(await counter(b.id)).toBe(2)
  })

  it('stays gapless, without deadlocks, under simultaneous writes', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    const seeded = await Promise.all(
      upTo(4).map(() => recordLend(user.client, { ...args(b, 1_000n), ...tom })),
    )
    // Loans and write-offs of one person, reversals and an edit, all at once.
    await Promise.all([
      ...upTo(5).map(() => recordLend(user.client, { ...args(b, 10n), ...tom })),
      ...upTo(5).map(() => recordWriteOff(user.client, { ...args(b, 1n), ...tom })),
      reverseEntry(user.client, seeded[0]!),
      reverseEntry(user.client, seeded[1]!),
      editEntry(user.client, seeded[2]!, { ...args(b, 900n), ...tom, type: 'lend' }),
    ])
    // 4 + 5 + 5 + 2 reversals + 2 for the edit.
    expect(await numbers(b.id)).toEqual(upTo(18))
    expect(await counter(b.id)).toBe(18)
  })

  it('cannot be chosen or changed by anyone using the app', async () => {
    const b = await createBook(user)
    const id = await recordLend(user.client, { ...args(b, 1n), counterpartyId: b.tom.id })

    // Even a direct insert by the database owner is renumbered.
    const forced = await transaction(async (q) => {
      const { rows } = await q(
        `insert into entries (book_id,entry_date,description,kind,created_by,entry_number)
         values ($1,'2026-04-10','x','transfer',$2,999) returning id, entry_number::int n`,
        [b.id, user.id],
      )
      await insertPosting(q, b, rows[0].id, b.defaultAccount, 1)
      await insertPosting(q, b, rows[0].id, b.bank, -1)
      return rows[0].n
    })
    expect(forced).toBe(2)

    await expect(
      pool.query('update entries set entry_number = 7 where id = $1', [id]),
    ).rejects.toThrow(/only permitted change/)
    for (const value of [0, 1, 3, 100]) {
      const byUser = await user.client
        .from('books')
        .update({ last_entry_number: value })
        .eq('id', b.id)
      expect(byUser.error?.code, String(value)).toBe('42501')
      // Behind the missing grant, the trigger refuses even the service role.
      const byService = await admin
        .from('books')
        .update({ last_entry_number: value })
        .eq('id', b.id)
      expect(byService.error?.message, String(value)).toMatch(/cannot be set by hand/)
    }
    // Other changes to a book still work, and a new book cannot start elsewhere.
    must(await admin.from('books').update({ name: 'Renamed' }).eq('id', b.id).select())
    const created = must(
      await admin
        .from('books')
        .insert({
          owner_id: user.id,
          kind: 'fie',
          name: 'Jumped',
          base_currency: 'EUR',
          last_entry_number: 500,
        })
        .select('last_entry_number')
        .single(),
    )
    expect(created.last_entry_number).toBe(0)
  })
})

afterAll(() => pool.end())
