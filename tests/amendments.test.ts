// One block per amendment in CLAUDE.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { purgeAccount } from '../src/lib/account.ts'
import {
  editEntry,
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
afterAll(() => pool.end())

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
  cashAccountId: b.cash,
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

const cashBalance = async (b: TestBook) => {
  const { rows } = await pool.query(
    'select coalesce(sum(amount_minor), 0)::text v from postings where account_id = any($1)',
    [[b.cash, b.bank]],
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
    ['lend', 'incomeAccount', 'cash'],
    ['lend', 'cash', 'tomAccount'],
    ['borrow', 'tomAccount', 'cash'],
    ['money_in', 'cash', 'tomAccount'],
    ['money_out', 'badDebt', 'cash'],
    ['transfer', 'cash', 'cash'],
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
    const category = must(
      await user.client
        .from('categories')
        .insert({
          book_id: book.id,
          name: 'Sneaky',
          direction: 'expense',
          account_id: book.badDebt,
          account_kind: 'expense',
        })
        .select('id')
        .single(),
    ).id
    await expect(
      recordMoneyOut(user.client, { ...args(book, 5n), categoryId: category }),
    ).rejects.toThrow(/do not match/)
  })

  it('keeps built-in accounts from being deleted', async () => {
    const { error } = await user.client.from('accounts').delete().eq('id', book.badDebt)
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
        'bad_debt', 'bank', 'cash', 'opening_balance', 'owner_equity',
      ])
      expect(new Set(b.categories.map((c) => c.direction))).toEqual(new Set(['income', 'expense']))
    }
  })

  it('can record money straight away', async () => {
    const own = must(await fresh.client.from('books').select('id').eq('kind', 'fie').single())
    const cash = must(
      await fresh.client
        .from('accounts')
        .select('id')
        .eq('book_id', own.id)
        .eq('system_key', 'cash')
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
      cashAccountId: cash.id,
      categoryId: category.id,
      amountMinor: 100n,
      currency: 'EUR',
      date: today(),
      description: 'first sale',
    })
    expect(await postingsOf(fresh.client, id)).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
describe('C. opening balances', () => {
  it('"Tom already owes me 200": CP +200 / opening_balance -200, cash untouched', async () => {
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
    expect(await cashBalance(b)).toBe(0n)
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
    expect(await cashBalance(b)).toBe(0n)
  })
})

// ---------------------------------------------------------------------------
describe('D. write-off', () => {
  it('posts CP -X against bad_debt, without cash or cash-basis expense', async () => {
    const b = await createBook(user)
    const tom = { counterpartyId: b.tom.id }
    await recordLend(user.client, { ...args(b, 5_000n), ...tom })
    const cashBefore = await cashBalance(b)

    const id = await recordWriteOff(user.client, { ...args(b, 3_000n), ...tom })
    expect(await lines(user, id)).toEqual([
      [b.badDebt, 3_000n],
      [b.tom.accountId, -3_000n],
    ])
    expect((await entryById(user.client, id)).kind).toBe('adjustment')
    expect(await owed(b.tom.id)).toBe(2_000n)
    expect(await cashBalance(b)).toBe(cashBefore)
    expect(await fetchYearSummaries(user.client, b.id, 2026)).toEqual([])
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
      [b.cash, -4_500n],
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

  async function populated() {
    const u = await createUser()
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
