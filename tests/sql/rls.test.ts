// SQL-level RLS tests: queries run as the `authenticated` role with one user's
// JWT claims, the same way PostgREST runs them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pool, transaction } from '../helpers.ts'
import { makeUser, rpc, type SqlUser } from './fixtures.ts'

let a: SqlUser
let b: SqlUser
let entryB: string
let attachmentB: string
let itemB: string

const asA = (sql: string, params: unknown[] = []) => transaction((q) => q(sql, params), a.id)

beforeAll(async () => {
  ;[a, b] = [await makeUser(), await makeUser()]
  for (const user of [a, b]) {
    const entry = await rpc(user, `record_lend($1,777,'EUR','2026-01-01','x',$2,$3)`, [
      user.book, user.tom, user.defaultAccount,
    ])
    await rpc(user, `record_money_in($1,5,'EUR','2026-01-01','x',$2,$3)`, [
      user.book, user.incomeCategory, user.defaultAccount,
    ])
    const attachment = await transaction(async (q) => {
      const path = `${user.id}/${entry}`
      await q(`insert into storage.objects (bucket_id,name) values ('receipts',$1)`, [path])
      return q(
        `insert into attachments (entry_id,storage_path,mime)
         values ($1,$2,'image/png') returning id`,
        [entry, path],
      )
    }, user.id)
    const item = await transaction(
      (q) =>
        q(
          `insert into lent_items (book_id,counterparty_id,name,lent_on)
           values ($1,$2,'Drill','2026-01-01') returning id`,
          [user.book, user.tom],
        ),
      user.id,
    )
    if (user === b) {
      entryB = entry
      attachmentB = attachment.rows[0].id
      itemB = item.rows[0].id
    }
  }
})
afterAll(() => pool.end())

describe('reading', () => {
  it.each([
    'profiles', 'books', 'counterparties', 'accounts', 'categories', 'entries', 'postings',
    'attachments', 'lent_items',
    'v_account_balances', 'v_counterparty_balances', 'v_cashbook_year_summary',
  ])('A sees nothing of B in %s', async (relation) => {
    const { rows } = await asA(`select * from ${relation}`)
    expect(rows.length).toBeGreaterThan(0)
    const text = JSON.stringify(rows)
    for (const secret of [b.id, b.book, b.tom, b.defaultAccount, entryB, attachmentB, itemB]) {
      expect(text).not.toContain(secret)
    }
  })

  it('anon cannot read at all', async () => {
    const attempt = transaction(async (q) => {
      await q('set local role anon')
      await q('select * from public.books')
    })
    await expect(attempt).rejects.toThrow(/permission denied/)
  })
})

describe('writing', () => {
  it("A cannot lend in B's book", async () => {
    await expect(
      asA(`select record_lend($1,1,'EUR','2026-01-01','x',$2,$3)`, [b.book, b.tom, b.defaultAccount]),
    ).rejects.toThrow(/not found/)
  })
  it("A cannot reverse B's entry", async () => {
    await expect(asA('select reverse_entry($1)', [entryB])).rejects.toThrow(/not found/)
  })
  it("A cannot add a counterparty to B's book", async () => {
    await expect(
      asA(`insert into counterparties (book_id,name) values ($1,'z')`, [b.book]),
    ).rejects.toThrow(/row-level/)
  })
  // Users cannot write accounts at all; this checks the key behind that.
  it("an account in A's book cannot point at B's counterparty", async () => {
    await expect(
      pool.query(
        `insert into accounts (book_id,kind,name,counterparty_id) values ($1,'asset','z',$2)`,
        [a.book, b.tom],
      ),
    ).rejects.toThrow(/foreign key/)
  })
  it("A's category cannot point at B's account", async () => {
    await expect(
      asA(
        `insert into categories (book_id,name,direction,account_id,account_kind)
         values ($1,'z','income',$2,'income')`,
        [a.book, b.income],
      ),
    ).rejects.toThrow(/foreign key/)
  })
})

describe('attachments', () => {
  it("A cannot attach a file to B's entry", async () => {
    await expect(
      asA(`insert into attachments (entry_id,storage_path,mime) values ($1,$2,'image/png')`, [
        entryB, `${a.id}/sneaky`,
      ]),
    ).rejects.toThrow(/row-level/)
  })
  it("A cannot delete or update B's attachment", async () => {
    expect((await asA('delete from attachments where id=$1', [attachmentB])).rowCount).toBe(0)
    await expect(
      asA(`update attachments set mime='x' where id=$1`, [attachmentB]),
    ).rejects.toThrow(/permission denied/)
    const left = await pool.query('select mime from attachments where id=$1', [attachmentB])
    expect(left.rows).toEqual([{ mime: 'image/png' }])
  })
})

describe('lent_items', () => {
  it("A cannot add an item to B's book", async () => {
    await expect(
      asA(
        `insert into lent_items (book_id,counterparty_id,name,lent_on)
         values ($1,$2,'x','2026-01-01')`,
        [b.book, b.tom],
      ),
    ).rejects.toThrow(/row-level/)
  })
  it("A's item cannot point at B's counterparty", async () => {
    await expect(
      asA(
        `insert into lent_items (book_id,counterparty_id,name,lent_on)
         values ($1,$2,'x','2026-01-01')`,
        [a.book, b.tom],
      ),
    ).rejects.toThrow(/foreign key/)
  })
  it("A cannot update or delete B's item", async () => {
    expect((await asA(`update lent_items set name='x' where id=$1`, [itemB])).rowCount).toBe(0)
    expect((await asA('delete from lent_items where id=$1', [itemB])).rowCount).toBe(0)
    const left = await pool.query('select name from lent_items where id=$1', [itemB])
    expect(left.rows).toEqual([{ name: 'Drill' }])
  })
})
