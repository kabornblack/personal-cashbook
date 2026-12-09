// Balances and year figures as the app reads them.
import { beforeAll, describe, expect, it } from 'vitest'
import {
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordRepayment,
} from '../src/lib/ledger/index.ts'
import { fetchCounterpartyBalances, fetchYearSummaries } from '../src/lib/reports.ts'
import { createBook, createUser, type TestBook, type User } from './helpers.ts'

let user: User

beforeAll(async () => {
  user = await createUser()
})

const args = (book: TestBook, amountMinor: bigint, date = '2026-06-10') => ({
  bookId: book.id,
  amountMinor,
  currency: 'EUR',
  date,
  description: 'x',
  accountId: book.defaultAccount,
})

const balances = async (book: TestBook) =>
  (await fetchCounterpartyBalances(user.client))
    .filter((b) => b.bookId === book.id)
    .map((b) => [b.name, b.balanceMinor])

describe('v_counterparty_balances', () => {
  it('lend then partial repayment leaves the remainder owed to the user', async () => {
    const book = await createBook(user)
    const tom = { counterpartyId: book.tom.id }
    await recordLend(user.client, { ...args(book, 5_000n), ...tom })
    expect(await balances(book)).toEqual([['Tom', 5_000n]])
    await recordRepayment(user.client, { ...args(book, 3_000n), ...tom, direction: 'in' })
    expect(await balances(book)).toEqual([['Tom', 2_000n]])
  })

  it('is negative while the user owes, and nets lending against borrowing', async () => {
    const book = await createBook(user)
    const tom = { counterpartyId: book.tom.id }
    await recordBorrow(user.client, { ...args(book, 5_000n), ...tom })
    await recordRepayment(user.client, { ...args(book, 2_000n), ...tom, direction: 'out' })
    expect(await balances(book)).toEqual([['Tom', -3_000n]])
    await recordLend(user.client, { ...args(book, 4_000n), ...tom })
    expect(await balances(book)).toEqual([['Tom', 1_000n]])
  })
})

describe('v_cashbook_year_summary', () => {
  const summary = async (book: TestBook, year: number) =>
    (await fetchYearSummaries(user.client, book.id, year)).map(
      ({ currency, incomeMinor, expenseMinor, netMinor }) => ({
        currency,
        incomeMinor,
        expenseMinor,
        netMinor,
      }),
    )

  const money = (book: TestBook, amount: bigint, date: string) => ({
    in: () =>
      recordMoneyIn(user.client, {
        ...args(book, amount, date),
        categoryId: book.incomeCategory,
      }),
    out: () =>
      recordMoneyOut(user.client, {
        ...args(book, amount, date),
        categoryId: book.expenseCategory,
      }),
  })

  it('counts income and expense by entry_date, and never loans', async () => {
    const book = await createBook(user)
    const tom = { counterpartyId: book.tom.id }
    await money(book, 80_000n, '2026-01-01').in()
    await money(book, 2_000n, '2026-12-31').out()
    await money(book, 500n, '2025-12-31').out()
    await recordLend(user.client, { ...args(book, 9_999n), ...tom })
    await recordRepayment(user.client, { ...args(book, 1_111n), ...tom, direction: 'in' })
    // More than is still owed to the user, so that there is a debt to repay.
    await recordBorrow(user.client, { ...args(book, 17_777n), ...tom })
    await recordRepayment(user.client, { ...args(book, 2_222n), ...tom, direction: 'out' })

    expect(await summary(book, 2026)).toEqual([
      { currency: 'EUR', incomeMinor: 80_000n, expenseMinor: 2_000n, netMinor: 78_000n },
    ])
    expect(await summary(book, 2025)).toEqual([
      { currency: 'EUR', incomeMinor: 0n, expenseMinor: 500n, netMinor: -500n },
    ])
  })

  it("uses the book's fiscal year start month, labelled by the starting year", async () => {
    const book = await createBook(user, 4)
    await money(book, 100n, '2026-03-31').in()
    await money(book, 200n, '2026-04-01').in()
    expect((await summary(book, 2025))[0]?.incomeMinor).toBe(100n)
    expect((await summary(book, 2026))[0]?.incomeMinor).toBe(200n)
  })

  it('keeps currencies apart', async () => {
    const book = await createBook(user)
    await money(book, 100n, '2026-02-01').in()
    await recordMoneyIn(user.client, {
      ...args(book, 300n),
      currency: 'USD',
      categoryId: book.incomeCategory,
    })
    expect((await summary(book, 2026)).map((r) => [r.currency, r.incomeMinor])).toEqual([
      ['EUR', 100n],
      ['USD', 300n],
    ])
  })
})
