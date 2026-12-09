// SQL-level tests of the ledger triggers: no HTTP API, no client library, only
// what Postgres itself accepts or refuses.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pool, transaction } from '../helpers.ts'
import { lines, makeUser, one, rpc, type SqlUser } from './fixtures.ts'

let u: SqlUser
const ids: Record<string, string> = {}

const money = (fn: string, amount: number, category: string) =>
  rpc(u, `${fn}($1,$2,'EUR','2026-03-01','x',$3,$4)`, [u.book, amount, category, u.defaultAccount])
const person = (fn: string, amount: number) =>
  rpc(u, `${fn}($1,$2,'EUR','2026-03-02','x',$3,$4)`, [u.book, amount, u.tom, u.defaultAccount])
const repay = (direction: 'in' | 'out', amount: number) =>
  rpc(u, `record_repayment($1,$2,$3,'EUR','2026-03-03','x',$4,$5)`, [
    u.book, direction, amount, u.tom, u.defaultAccount,
  ])
const owner = (sql: string, params: unknown[] = []) => transaction((q) => q(sql, params))
const asUser = (sql: string, params: unknown[] = []) => transaction((q) => q(sql, params), u.id)

beforeAll(async () => {
  u = await makeUser()
  ids.moneyIn = await money('record_money_in', 10000, u.incomeCategory)
  ids.moneyOut = await money('record_money_out', 2000, u.expenseCategory)
  ids.lend = await person('record_lend', 5000)
  ids.repayIn = await repay('in', 3000)
})
afterAll(() => pool.end())

const balance = async () =>
  (
    await asUser(
      'select balance_minor::int v from v_counterparty_balances where counterparty_id=$1',
      [u.tom],
    )
  ).rows[0]?.v

describe('posting recipes', () => {
  it('money_in', async () => {
    expect(await lines(ids.moneyIn!)).toEqual([[u.defaultAccount, 10000], [u.income, -10000]])
  })
  it('money_out', async () => {
    expect(await lines(ids.moneyOut!)).toEqual([[u.expense, 2000], [u.defaultAccount, -2000]])
  })
  it('lend', async () => {
    expect(await lines(ids.lend!)).toEqual([[u.tomAccount, 5000], [u.defaultAccount, -5000]])
  })
  it('repayment_in', async () => {
    expect(await lines(ids.repayIn!)).toEqual([[u.defaultAccount, 3000], [u.tomAccount, -3000]])
  })
  it('lend 50 then repay 30 leaves 20', async () => {
    expect(await balance()).toBe(2000)
  })
  it('borrow and repayment_out', async () => {
    // Tom owes 2000; borrowing 2100 leaves 100 owed to him.
    expect(await lines(await person('record_borrow', 2100))).toEqual([
      [u.defaultAccount, 2100], [u.tomAccount, -2100],
    ])
    expect(await lines(await repay('out', 100))).toEqual([
      [u.tomAccount, 100], [u.defaultAccount, -100],
    ])
    // Back to where the other tests expect it.
    await person('record_lend', 2000)
  })
  it('refuses a repayment pointing the wrong way', async () => {
    await expect(repay('out', 1)).rejects.toThrow(/cannot be your repayment/)
  })
})

describe('reversals', () => {
  let reversal: string
  beforeAll(async () => {
    reversal = await rpc(u, 'reverse_entry($1)', [ids.lend])
  })

  it('negates the original', async () => {
    expect(await lines(reversal)).toEqual([[u.defaultAccount, 5000], [u.tomAccount, -5000]])
  })
  it('marks the original reversed', async () => {
    const row = await one('select reversed_by r from entries where id=$1', [ids.lend])
    expect(row.r).toBe(reversal)
  })
  it('refuses a second reversal', async () => {
    await expect(asUser('select reverse_entry($1)', [ids.lend])).rejects.toThrow(/already reversed/)
  })
  it('refuses to reverse a reversal', async () => {
    await expect(asUser('select reverse_entry($1)', [reversal])).rejects.toThrow(/cannot itself/)
  })
  it('keeps loans out of the year summary', async () => {
    const { rows } = await asUser(
      `select income_minor::int i, expense_minor::int e, net_minor::int n
         from v_cashbook_year_summary where book_id=$1 and fiscal_year=2026`,
      [u.book],
    )
    expect(rows).toEqual([{ i: 10000, e: 2000, n: 8000 }])
  })
})

type Line = [account: () => string, amount: number, currency?: string]
// As the database owner: signed-in users cannot write these tables at all.
const raw = (postings: Line[]) =>
  transaction(async (q) => {
    const { rows } = await q(
      `insert into entries (book_id,entry_date,description,kind,created_by)
       values ($1,'2026-01-01','r','transfer',$2) returning id`,
      [u.book, u.id],
    )
    for (const [account, amount, currency = 'EUR'] of postings) {
      await q(
        `insert into postings (entry_id,account_id,book_id,amount_minor,currency)
         values ($1,$2,$3,$4,$5)`,
        [rows[0].id, account(), u.book, amount, currency],
      )
    }
  })

const main = () => u.defaultAccount
const income = () => u.income

describe('balance at COMMIT', () => {
  it('rejects an unbalanced entry', async () => {
    await expect(raw([[main, 5], [income, -4]])).rejects.toThrow(/unbalanced/)
  })
  it('rejects balance only across currencies', async () => {
    await expect(raw([[main, 5], [income, -5, 'USD']])).rejects.toThrow(/unbalanced/)
  })
  it('rejects an entry with no postings', async () => {
    await expect(raw([])).rejects.toThrow(/at least two/)
  })
  it('rejects a single posting', async () => {
    await expect(raw([[main, 5]])).rejects.toThrow(/at least two/)
  })
  it('accepts a balanced entry built over several statements', async () => {
    await expect(raw([[main, 5], [income, -3], [income, -2]])).resolves.toBeUndefined()
  })
})

describe('append-only', () => {
  it('refuses late postings', async () => {
    const late = transaction(async (q) => {
      for (const amount of [1, -1]) {
        await q(
          `insert into postings (entry_id,account_id,book_id,amount_minor,currency)
           values ($1,$2,$3,$4,'EUR')`,
          [ids.moneyIn, u.defaultAccount, u.book, amount],
        )
      }
    })
    await expect(late).rejects.toThrow(/transaction that created/)
  })

  const mutations: Array<[string, string]> = [
    ['update posting', 'update postings set amount_minor=1 where entry_id=$1'],
    ['delete posting', 'delete from postings where entry_id=$1'],
    ['delete entry', 'delete from entries where id=$1'],
  ]
  it.each(mutations)('refuses %s as the user', async (_name, sql) => {
    await expect(asUser(sql, [ids.moneyIn])).rejects.toThrow(/permission denied/)
  })
  it.each(mutations)('refuses %s as the database owner', async (_name, sql) => {
    await expect(owner(sql, [ids.moneyIn])).rejects.toThrow(/append-only/)
  })
  it('refuses TRUNCATE ... CASCADE from books', async () => {
    await expect(owner('truncate books cascade')).rejects.toThrow(/append-only/)
  })
  it('refuses to edit an entry', async () => {
    await expect(
      owner(`update entries set description='z' where id=$1`, [ids.moneyIn]),
    ).rejects.toThrow(/only permitted change/)
  })
  it('refuses a reversed_by that points at an unrelated entry', async () => {
    await expect(
      owner('update entries set reversed_by=$1 where id=$2', [ids.moneyOut, ids.moneyIn]),
    ).rejects.toThrow(/does not reverse it/)
  })
})

describe('accounts and counterparties', () => {
  // Run as the owner: users have no grant to reach these triggers at all.
  it("refuses to change an account's kind", async () => {
    await expect(owner(`update accounts set kind='asset' where id=$1`, [u.income])).rejects.toThrow(
      /cannot be changed/,
    )
  })
  it("refuses to delete a counterparty's account on its own", async () => {
    await expect(owner('delete from accounts where id=$1', [u.tomAccount])).rejects.toThrow(
      /only together/,
    )
  })
  it('refuses to delete a counterparty with history', async () => {
    await expect(owner('delete from counterparties where id=$1', [u.tom])).rejects.toThrow(
      /foreign key/,
    )
  })
  it('deletes an unused counterparty together with its account', async () => {
    const { rows } = await asUser(
      `insert into counterparties (book_id,name) values ($1,'Ann') returning id`,
      [u.book],
    )
    await owner('delete from counterparties where id=$1', [rows[0].id])
    const left = await pool.query('select 1 from accounts where counterparty_id=$1', [rows[0].id])
    expect(left.rowCount).toBe(0)
  })
  it('blocks a plain delete of a user who has ledger history', async () => {
    await expect(owner('delete from auth.users where id=$1', [u.id])).rejects.toThrow(
      /append-only|foreign key/,
    )
  })
})
