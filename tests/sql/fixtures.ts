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
  // As the owner: users cannot create books themselves.
  const { rows } = await pool.query(
    `insert into books (owner_id,kind,name,base_currency)
     values ($1,'fie','b','EUR') returning id`,
    [id],
  )
  const book = rows[0].id as string
  return transaction(async (q) => {
    const first = async (sql: string, params: unknown[]) =>
      (await q(sql, params)).rows[0].id as string

    // The book arrives with its built-in accounts and starter categories.
    const defaultAccount = await first(`select id from accounts where book_id=$1 and system_key='default'`, [
      book,
    ])
    const category = async (name: string) =>
      (await q('select id, account_id from categories where book_id=$1 and name=$2', [book, name]))
        .rows[0] as { id: string; account_id: string }
    const { id: incomeCategory, account_id: income } = await category('Sales')
    const { id: expenseCategory, account_id: expense } = await category('Fuel')
    const tom = await first(
      `insert into counterparties (book_id,name) values ($1,'Tom') returning id`,
      [book],
    )
    const tomAccount = await first('select id from accounts where counterparty_id=$1', [tom])
    return { id, book, defaultAccount, income, expense, incomeCategory, expenseCategory, tom, tomAccount }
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
