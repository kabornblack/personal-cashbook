// Each ledger function, asserting the exact postings the database ends up with.
import { beforeAll, describe, expect, it } from 'vitest'
import {
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordRepayment,
  reverseEntry,
} from '../src/lib/ledger/index.ts'
import {
  createBook,
  createUser,
  entryById,
  must,
  postingsOf,
  type TestBook,
  type User,
} from './helpers.ts'

let user: User
let book: TestBook

beforeAll(async () => {
  user = await createUser()
  book = await createBook(user)
})

const base = () => ({
  bookId: book.id,
  currency: 'EUR',
  date: '2026-03-15',
  description: 'test',
  cashAccountId: book.cash,
})

/** The two postings: +amount on `debit`, -amount on `credit`. */
const pair = (debit: string, credit: string, amount: bigint) => [
  { accountId: debit, bookId: book.id, amount, currency: 'EUR' },
  { accountId: credit, bookId: book.id, amount: -amount, currency: 'EUR' },
]

describe('posting recipes', () => {
  it('recordMoneyIn: cash +, income account -', async () => {
    const id = await recordMoneyIn(user.client, {
      ...base(),
      amountMinor: 10_000n,
      categoryId: book.incomeCategory,
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.cash, book.incomeAccount, 10_000n))
    expect(await entryById(user.client, id)).toMatchObject({
      kind: 'money_in',
      book_id: book.id,
      entry_date: '2026-03-15',
      description: 'test',
      counterparty_id: null,
      created_by: user.id,
      reverses: null,
      reversed_by: null,
    })
  })

  it('recordMoneyOut: expense account +, cash -', async () => {
    const id = await recordMoneyOut(user.client, {
      ...base(),
      amountMinor: 2_000n,
      categoryId: book.expenseCategory,
      counterpartyId: book.tom.id,
      note: 'receipt in glovebox',
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.expenseAccount, book.cash, 2_000n))
    expect(await entryById(user.client, id)).toMatchObject({
      kind: 'money_out',
      counterparty_id: book.tom.id,
      note: 'receipt in glovebox',
    })
  })

  it('recordLend: counterparty +, cash -', async () => {
    const id = await recordLend(user.client, {
      ...base(),
      amountMinor: 5_000n,
      counterpartyId: book.tom.id,
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.tom.accountId, book.cash, 5_000n))
    expect(await entryById(user.client, id)).toMatchObject({
      kind: 'lend',
      counterparty_id: book.tom.id,
    })
  })

  it('recordBorrow: cash +, counterparty -', async () => {
    const id = await recordBorrow(user.client, {
      ...base(),
      amountMinor: 5_000n,
      counterpartyId: book.tom.id,
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.cash, book.tom.accountId, 5_000n))
    expect((await entryById(user.client, id)).kind).toBe('borrow')
  })

  it('recordRepayment in: cash +, counterparty -', async () => {
    const id = await recordRepayment(user.client, {
      ...base(),
      direction: 'in',
      amountMinor: 3_000n,
      counterpartyId: book.tom.id,
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.cash, book.tom.accountId, 3_000n))
    expect((await entryById(user.client, id)).kind).toBe('repayment_in')
  })

  it('recordRepayment out: counterparty +, cash -', async () => {
    const id = await recordRepayment(user.client, {
      ...base(),
      direction: 'out',
      amountMinor: 3_000n,
      counterpartyId: book.tom.id,
      cashAccountId: book.bank,
    })
    expect(await postingsOf(user.client, id)).toEqual(pair(book.tom.accountId, book.bank, 3_000n))
    expect((await entryById(user.client, id)).kind).toBe('repayment_out')
  })

  it('reverseEntry: exact negation, linked both ways, same date and kind', async () => {
    const original = await recordLend(user.client, {
      ...base(),
      date: '2025-12-30',
      amountMinor: 7_500n,
      counterpartyId: book.tom.id,
    })
    const reversal = await reverseEntry(user.client, original)

    expect(await postingsOf(user.client, reversal)).toEqual(
      pair(book.cash, book.tom.accountId, 7_500n),
    )
    expect(await entryById(user.client, reversal)).toMatchObject({
      kind: 'lend',
      counterparty_id: book.tom.id,
      entry_date: '2025-12-30',
      description: 'Reversal: test',
      reverses: original,
      reversed_by: null,
    })
    expect((await entryById(user.client, original)).reversed_by).toBe(reversal)
    // The original's postings are untouched.
    expect(await postingsOf(user.client, original)).toEqual(
      pair(book.tom.accountId, book.cash, 7_500n),
    )
  })

  it('reverseEntry accepts another date and description', async () => {
    const original = await recordMoneyOut(user.client, {
      ...base(),
      amountMinor: 100n,
      categoryId: book.expenseCategory,
    })
    const reversal = await reverseEntry(user.client, original, {
      date: '2026-04-01',
      description: 'Refunded',
    })
    expect(await entryById(user.client, reversal)).toMatchObject({
      entry_date: '2026-04-01',
      description: 'Refunded',
    })
  })

  it('keeps amounts beyond float precision exact', async () => {
    const huge = 9_007_199_254_740_993n // 2^53 + 1
    const id = await recordMoneyIn(user.client, {
      ...base(),
      currency: 'JPY',
      amountMinor: huge,
      categoryId: book.incomeCategory,
    })
    expect((await postingsOf(user.client, id)).map((p) => p.amount)).toEqual([huge, -huge])
  })
})

describe('invalid input writes nothing', () => {
  const entryCount = async () =>
    (await user.client.from('entries').select('id', { count: 'exact', head: true })).count

  const cases: Array<[string, () => Promise<string>, RegExp]> = [
    [
      'zero amount',
      () => recordLend(user.client, { ...base(), amountMinor: 0n, counterpartyId: book.tom.id }),
      /positive/,
    ],
    [
      'negative amount',
      () => recordLend(user.client, { ...base(), amountMinor: -5n, counterpartyId: book.tom.id }),
      /positive/,
    ],
    [
      'lower-case currency',
      () =>
        recordLend(user.client, {
          ...base(),
          currency: 'eur',
          amountMinor: 5n,
          counterpartyId: book.tom.id,
        }),
      /ISO code/,
    ],
    [
      'expense category used for money in',
      () =>
        recordMoneyIn(user.client, {
          ...base(),
          amountMinor: 5n,
          categoryId: book.expenseCategory,
        }),
      /not an income category/,
    ],
    [
      "a person's account used as cash",
      () =>
        recordLend(user.client, {
          ...base(),
          amountMinor: 5n,
          counterpartyId: book.tom.id,
          cashAccountId: book.tom.accountId,
        }),
      /not a money account/,
    ],
    [
      'unknown repayment direction',
      () =>
        recordRepayment(user.client, {
          ...base(),
          direction: 'sideways' as 'in',
          amountMinor: 5n,
          counterpartyId: book.tom.id,
        }),
      /'in' or 'out'/,
    ],
  ]

  it.each(cases)('%s', async (_name, call, message) => {
    const before = await entryCount()
    await expect(call()).rejects.toThrow(message)
    expect(await entryCount()).toBe(before)
  })

  it('refuses to reverse twice, or to reverse a reversal', async () => {
    const original = await recordBorrow(user.client, {
      ...base(),
      amountMinor: 5n,
      counterpartyId: book.tom.id,
    })
    const reversal = await reverseEntry(user.client, original)
    await expect(reverseEntry(user.client, original)).rejects.toThrow(/already reversed/)
    await expect(reverseEntry(user.client, reversal)).rejects.toThrow(/cannot itself be reversed/)
  })

  it('lets only one of two concurrent reversals through', async () => {
    const original = await recordBorrow(user.client, {
      ...base(),
      amountMinor: 5n,
      counterpartyId: book.tom.id,
    })
    const results = await Promise.allSettled([
      reverseEntry(user.client, original),
      reverseEntry(user.client, original),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const reversals = must(
      await user.client.from('entries').select('id').eq('reverses', original),
    )
    expect(reversals).toHaveLength(1)
  })
})
