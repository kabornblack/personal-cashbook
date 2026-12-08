// Fixtures made with SQL only. The user row goes straight into auth.users, which
// fires the sign-up bootstrap; the tests then use a book of their own.
import { randomUUID } from 'node:crypto'
import { pool, transaction } from '../helpers.ts'

export const one = async (sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows[0]

export async function makeUser() {
  const id = randomUUID()
  await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [
    id,
    `sql-${id}@cashbook.local`,
  ])
  return transaction(async (q) => {
    const first = async (sql: string, params: unknown[]) =>
      (await q(sql, params)).rows[0].id as string

    const book = await first(
      `insert into books (owner_id,kind,name,base_currency)
       values ($1,'fie','b','EUR') returning id`,
      [id],
    )
    const account = (kind: string, name: string) =>
      first('insert into accounts (book_id,kind,name) values ($1,$2,$3) returning id', [
        book, kind, name,
      ])
    const cash = await account('asset', 'Cash')
    await q(
      `insert into accounts (book_id,kind,name,system_key) values
         ($1,'equity','Opening balance','opening_balance'),
         ($1,'expense','Written off','bad_debt')`,
      [book],
    )
    const income = await account('income', 'Sales')
    const expense = await account('expense', 'Fuel')
    const category = (direction: string, accountId: string) =>
      first(
        `insert into categories (book_id,name,direction,account_id,account_kind)
         values ($1,$2::text,$2::category_direction,$3,$2::text::account_kind) returning id`,
        [book, direction, accountId],
      )
    const incomeCategory = await category('income', income)
    const expenseCategory = await category('expense', expense)
    const tom = await first(
      `insert into counterparties (book_id,name) values ($1,'Tom') returning id`,
      [book],
    )
    const tomAccount = await first('select id from accounts where counterparty_id=$1', [tom])
    return { id, book, cash, income, expense, incomeCategory, expenseCategory, tom, tomAccount }
  }, id)
}

export type SqlUser = Awaited<ReturnType<typeof makeUser>>

/** Calls a ledger function as the user and returns the new entry id. */
export const rpc = (user: SqlUser, call: string, params: unknown[]): Promise<string> =>
  transaction(async (q) => (await q(`select ${call} as id`, params)).rows[0].id, user.id)

/** [accountId, amount] pairs of an entry, debit first. */
export const lines = async (entryId: string) =>
  (
    await pool.query(
      'select account_id a, amount_minor::int v from postings where entry_id=$1 order by amount_minor desc',
      [entryId],
    )
  ).rows.map((r) => [r.a, r.v])
