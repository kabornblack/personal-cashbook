// The database itself refuses bad ledger writes, whoever the client is.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { recordLend, recordMoneyIn, reverseEntry } from '../src/lib/ledger/index.ts'
import {
  admin,
  createBook,
  createUser,
  entryById,
  insertEntry,
  insertPosting,
  must,
  pool,
  postingsOf,
  type Query,
  type TestBook,
  transaction,
  type User,
} from './helpers.ts'

let user: User
let book: TestBook
let entryId: string // an existing, committed, balanced entry

beforeAll(async () => {
  user = await createUser()
  book = await createBook(user)
  entryId = await recordMoneyIn(user.client, {
    bookId: book.id,
    amountMinor: 10_000n,
    currency: 'EUR',
    date: '2026-03-01',
    description: 'existing',
    accountId: book.defaultAccount,
    categoryId: book.incomeCategory,
  })
})

afterAll(() => pool.end())

const exists = async (id: string) =>
  (await pool.query('select 1 from public.entries where id = $1', [id])).rowCount === 1

/**
 * Writes an entry with the given postings in one transaction, as the database
 * owner: signed-in users cannot write these tables at all.
 */
async function rawEntry(lines: Array<[() => string, number, string?]>) {
  let id = ''
  let reachedCommit = false
  const done = transaction(async (query) => {
    id = await insertEntry(query, book, user.id)
    for (const [account, amount, currency] of lines) {
      await insertPosting(query, book, id, account(), amount, currency)
    }
    reachedCommit = true
  })
  return { done, id: () => id, reachedCommit: () => reachedCommit }
}

const main = () => book.defaultAccount
const bank = () => book.bank

describe('balance (deferred to COMMIT)', () => {
  it('accepts a balanced entry built across several statements', async () => {
    const tx = await rawEntry([
      [bank, 100],
      [main, -60],
      [main, -40],
    ])
    await tx.done
    expect(await exists(tx.id())).toBe(true)
  })

  it.each([
    ['unbalanced', [[bank, 100], [main, -99]], /unbalanced/],
    ['no postings at all', [], /at least two postings/],
    ['a single posting', [[bank, 100]], /at least two postings/],
    ['balanced only across currencies', [[bank, 100, 'EUR'], [main, -100, 'USD']], /unbalanced/],
  ] as Array<[string, Array<[() => string, number, string?]>, RegExp]>)(
    'rejects %s at COMMIT and keeps nothing',
    async (_name, lines, message) => {
      const tx = await rawEntry(lines)
      await expect(tx.done).rejects.toThrow(message)
      // Every statement succeeded; the COMMIT is what failed.
      expect(tx.reachedCommit()).toBe(true)
      expect(await exists(tx.id())).toBe(false)
    },
  )

  it('rejects an entry sent through the HTTP API without postings', async () => {
    const row = {
      book_id: book.id,
      entry_date: '2026-03-01',
      description: 'empty',
      kind: 'transfer' as const,
      created_by: user.id,
    }
    const asService = await admin.from('entries').insert(row)
    expect(asService.error?.message).toMatch(/at least two postings/)
    const asUser = await user.client.from('entries').insert(row)
    expect(asUser.error?.code).toBe('42501')
  })
})

describe('no late postings', () => {
  const addPair = async (query: Query) => {
    await insertPosting(query, book, entryId, book.bank, 1)
    await insertPosting(query, book, entryId, book.defaultAccount, -1)
  }

  it('rejects even a balanced pair added to an existing entry', async () => {
    await expect(transaction(addPair, user.id)).rejects.toThrow(/permission denied/)
    await expect(transaction(addPair)).rejects.toThrow(/transaction that created/)
    expect(await postingsOf(user.client, entryId)).toHaveLength(2)
  })

  it('ignores client-supplied created_at and created_xid', async () => {
    const row = await transaction(async (query) => {
      const { rows } = await query(
        `insert into public.entries
           (book_id, entry_date, description, kind, created_by, created_at, created_xid)
         values ($1, '2026-03-01', 'forged', 'transfer', $2, '2000-01-01', '1')
         returning id,
                   created_at = transaction_timestamp() as stamped,
                   created_xid = pg_current_xact_id() as current_xid`,
        [book.id, user.id],
      )
      await insertPosting(query, book, rows[0].id, book.bank, 1)
      await insertPosting(query, book, rows[0].id, book.defaultAccount, -1)
      return rows[0]
    })
    expect(row).toMatchObject({ stamped: true, current_xid: true })
  })
})

describe('append-only', () => {
  const statements: Array<[string, string]> = [
    ['UPDATE postings', 'update public.postings set amount_minor = amount_minor * 2 where entry_id = $1'],
    ['DELETE postings', 'delete from public.postings where entry_id = $1'],
    ['DELETE entries', 'delete from public.entries where id = $1'],
  ]

  it.each(statements)('%s is refused to the signed-in user', async (_name, sql) => {
    await expect(transaction((q) => q(sql, [entryId]), user.id)).rejects.toThrow(
      /permission denied/,
    )
  })

  it.each(statements)('%s is refused even to the database owner', async (_name, sql) => {
    await expect(transaction((q) => q(sql, [entryId]))).rejects.toThrow(/append-only/)
  })

  it('refuses UPDATE and DELETE on postings over the HTTP API, including service_role', async () => {
    const asUser = [
      await user.client.from('postings').update({ amount_minor: 1 }).eq('entry_id', entryId),
      await user.client.from('postings').delete().eq('entry_id', entryId),
    ]
    for (const { error } of asUser) expect(error?.code).toBe('42501')

    const asService = [
      await admin.from('postings').update({ amount_minor: 1 }).eq('entry_id', entryId),
      await admin.from('postings').delete().eq('entry_id', entryId),
    ]
    for (const { error } of asService) expect(error?.message).toMatch(/append-only/)

    expect((await postingsOf(user.client, entryId)).map((p) => p.amount)).toEqual([
      10_000n,
      -10_000n,
    ])
  })

  it('refuses TRUNCATE', async () => {
    await expect(transaction((q) => q('truncate public.postings'))).rejects.toThrow(/append-only/)
    await expect(transaction((q) => q('truncate public.books cascade'))).rejects.toThrow(
      /append-only/,
    )
  })

  it.each([
    "description = 'edited'",
    "entry_date = '2020-01-01'",
    "kind = 'adjustment'",
    "note = 'x'",
    'created_at = now()',
  ])('refuses to change an entry: %s', async (assignment) => {
    await expect(
      transaction((q) => q(`update public.entries set ${assignment} where id = $1`, [entryId])),
    ).rejects.toThrow(/only permitted change/)
  })
})

describe('reversals', () => {
  const lend = () =>
    recordLend(user.client, {
      bookId: book.id,
      amountMinor: 4_200n,
      currency: 'EUR',
      date: '2026-03-02',
      description: 'lend',
      accountId: book.defaultAccount,
      counterpartyId: book.tom.id,
    })

  /** Hand-written reversal of `original`, optionally wrong in one way. */
  async function rawReversal(original: string, amount: number, link: boolean) {
    return transaction(async (query) => {
      const { rows } = await query(
        `insert into public.entries
           (book_id, entry_date, description, kind, created_by, reverses)
         values ($1, '2026-03-02', 'raw reversal', 'transfer', $2, $3) returning id`,
        [book.id, user.id, original],
      )
      await insertPosting(query, book, rows[0].id, book.tom.accountId, -amount)
      await insertPosting(query, book, rows[0].id, book.defaultAccount, amount)
      if (link) {
        await query('update public.entries set reversed_by = $1 where id = $2', [
          rows[0].id,
          original,
        ])
      }
    })
  }

  it('rejects a reversal that does not exactly negate the original', async () => {
    await expect(rawReversal(await lend(), 4_199, true)).rejects.toThrow(/exactly negate/)
  })

  it('rejects a reversal that leaves the original unmarked', async () => {
    await expect(rawReversal(await lend(), 4_200, false)).rejects.toThrow(/reversed_by/)
  })

  it('rejects marking an entry reversed by an unrelated entry', async () => {
    const { error } = await admin
      .from('entries')
      .update({ reversed_by: entryId })
      .eq('id', await lend())
    expect(error?.message).toMatch(/does not reverse it/)
  })

  it('makes reversed_by write-once', async () => {
    const original = await lend()
    await reverseEntry(user.client, original)
    for (const value of [entryId, null]) {
      const { error } = await admin
        .from('entries')
        .update({ reversed_by: value })
        .eq('id', original)
      expect(error?.message).toMatch(/only permitted change/)
    }
  })

  it('rejects a reversal filed in a different book', async () => {
    const other = await createBook(user)
    const original = await lend()
    await expect(
      transaction((q) =>
        q(
          `insert into public.entries
             (book_id, entry_date, description, kind, created_by, reverses)
           values ($1, '2026-03-02', 'x', 'transfer', $2, $3)`,
          [other.id, user.id, original],
        ),
      ),
    ).rejects.toThrow(/foreign key/)
  })

  it('leaves a net zero balance in every view', async () => {
    const fresh = await createBook(user)
    const common = {
      bookId: fresh.id,
      currency: 'EUR',
      date: '2026-05-05',
      description: 'to be reversed',
      accountId: fresh.defaultAccount,
    }
    const income = await recordMoneyIn(user.client, {
      ...common,
      amountMinor: 12_345n,
      categoryId: fresh.incomeCategory,
    })
    const loan = await recordLend(user.client, {
      ...common,
      amountMinor: 6_789n,
      counterpartyId: fresh.tom.id,
    })
    const reversal = await reverseEntry(user.client, income)
    await reverseEntry(user.client, loan)
    expect((await entryById(user.client, income)).reversed_by).toBe(reversal)

    const accounts = must(
      await user.client.from('v_account_balances').select('*').eq('book_id', fresh.id),
    )
    expect(accounts).toHaveLength(3) // default account, income, Tom
    expect(accounts.every((a) => a.balance_minor === 0)).toBe(true)

    const people = must(
      await user.client.from('v_counterparty_balances').select('*').eq('book_id', fresh.id),
    )
    expect(people.map((p) => p.balance_minor)).toEqual([0])

    const years = must(
      await user.client.from('v_cashbook_year_summary').select('*').eq('book_id', fresh.id),
    )
    expect(years).toMatchObject([
      { fiscal_year: 2026, income_minor: 0, expense_minor: 0, net_minor: 0 },
    ])
  })
})

describe('accounts keep their meaning', () => {
  it('refuses to change kind, system_key or counterparty', async () => {
    for (const patch of [{ kind: 'asset' as const }, { system_key: 'bank2' }]) {
      const { error } = await admin
        .from('accounts')
        .update(patch)
        .eq('id', book.incomeAccount)
      expect(error?.message).toMatch(/cannot be changed/)
    }
    const { error } = await admin
      .from('accounts')
      .update({ counterparty_id: null })
      .eq('id', book.tom.accountId)
    expect(error?.message).toMatch(/cannot be changed/)
  })

  it('lets two people share a name, each with an account of their own', async () => {
    const one = await book.counterparty('Twin')
    const two = await book.counterparty('twin')
    expect(one.id).not.toBe(two.id)
    expect(one.accountId).not.toBe(two.accountId)
  })

  it('keeps exactly one account per counterparty', async () => {
    const ann = await book.counterparty('Ann')
    const accounts = () =>
      user.client.from('accounts').select('name, kind').eq('counterparty_id', ann.id)

    const second = await admin
      .from('accounts')
      .insert({ book_id: book.id, kind: 'asset', name: 'Ann 2', counterparty_id: ann.id })
    expect(second.error?.code).toBe('23505')

    const alone = await admin.from('accounts').delete().eq('id', ann.accountId)
    expect(alone.error?.message).toMatch(/only together with the counterparty/)

    must(await user.client.from('counterparties').update({ name: 'Anne' }).eq('id', ann.id))
    expect(must(await accounts())).toEqual([{ name: 'Anne', kind: 'asset' }])

    const removed = await admin.from('counterparties').delete().eq('id', ann.id)
    expect(removed.error).toBeNull()
    expect(must(await accounts())).toEqual([])
  })

  it('refuses to delete a counterparty that has history', async () => {
    const bob = await book.counterparty('Bob')
    await recordLend(user.client, {
      bookId: book.id,
      amountMinor: 1n,
      currency: 'EUR',
      date: '2026-03-03',
      description: 'x',
      accountId: book.defaultAccount,
      counterpartyId: bob.id,
    })
    const { error } = await admin.from('counterparties').delete().eq('id', bob.id)
    expect(error?.code).toBe('23503')
  })
})
