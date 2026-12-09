// A repeated request against the real database: it writes once, and says what it
// wrote.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  editEntry,
  isTransient,
  type LendArgs,
  recordBorrow,
  recordLend,
  recordRepayment,
  recordWriteOff,
  REQUEST_MISMATCH,
  reverseEntry,
} from '../src/lib/ledger/index.ts'
import {
  createBook,
  createUser,
  must,
  pool,
  type TestBook,
  transaction,
  type User,
} from './helpers.ts'

let user: User
let book: TestBook

beforeAll(async () => {
  user = await createUser()
  book = await createBook(user)
})
afterAll(() => pool.end())

const lending = (b: TestBook, extra: Partial<LendArgs> = {}): LendArgs => ({
  bookId: b.id,
  amountMinor: 5_000n,
  currency: 'EUR',
  date: '2026-03-01',
  description: 'Lent to Tom',
  counterpartyId: b.tom.id,
  accountId: b.defaultAccount,
  ...extra,
})

const entriesOf = async (b: TestBook) =>
  must(
    await user.client
      .from('entries')
      .select('id, entry_number')
      .eq('book_id', b.id)
      .order('entry_number'),
  )

const mismatch = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toMatchObject({ code: REQUEST_MISMATCH })
  expect(isTransient(error)).toBe(false)
}

describe('a request id', () => {
  it('sent twice yields one entry, and both calls resolve to it', async () => {
    const b = await createBook(user)
    const args = lending(b, { requestId: randomUUID() })
    const first = await recordLend(user.client, args)
    expect(await recordLend(user.client, args)).toBe(first)
    expect(await entriesOf(b)).toHaveLength(1)
  })

  it('sent several times at once still yields one entry', async () => {
    const b = await createBook(user)
    const args = lending(b, { requestId: randomUUID() })
    const ids = await Promise.all(Array.from({ length: 5 }, () => recordLend(user.client, args)))
    expect(new Set(ids).size).toBe(1)
    expect(await entriesOf(b)).toHaveLength(1)
  })

  it('differs for two identical loans on one day, which are both recorded', async () => {
    const b = await createBook(user)
    const first = await recordLend(user.client, lending(b, { requestId: randomUUID() }))
    const second = await recordLend(user.client, lending(b, { requestId: randomUUID() }))
    expect(second).not.toBe(first)
    expect(await entriesOf(b)).toHaveLength(2)
  })

  it('reused for different contents is refused, and writes nothing', async () => {
    const b = await createBook(user)
    const args = lending(b, { requestId: randomUUID() })
    await recordLend(user.client, args)
    await mismatch(recordLend(user.client, { ...args, amountMinor: 5_001n }))
    await mismatch(recordLend(user.client, { ...args, note: 'another' }))
    await mismatch(recordBorrow(user.client, args))
    expect(await entriesOf(b)).toHaveLength(1)
    // No number was used up by the refusals.
    await recordLend(user.client, lending(b))
    expect((await entriesOf(b)).map((e) => Number(e.entry_number))).toEqual([1, 2])
  })

  it('is unique per book, not across books', async () => {
    const [one, two] = [await createBook(user), await createBook(user)]
    const requestId = randomUUID()
    await recordLend(user.client, lending(one, { requestId }))
    await recordLend(user.client, lending(two, { requestId }))
    expect(await entriesOf(one)).toHaveLength(1)
    expect(await entriesOf(two)).toHaveLength(1)
  })

  it('is held to that by a constraint, whoever inserts', async () => {
    const requestId = randomUUID()
    await recordLend(user.client, lending(book, { requestId }))
    const attempt = transaction((q) =>
      q(
        `insert into public.entries
           (book_id, entry_date, description, kind, created_by, request_id, request_hash)
         values ($1, '2026-03-01', 'raw', 'transfer', $2, $3, 'x')`,
        [book.id, user.id, requestId],
      ),
    )
    await expect(attempt).rejects.toThrow(/entries_book_request_unique/)
  })

  it('answers a repeated write-off, though less is owed by then', async () => {
    const b = await createBook(user)
    await recordLend(user.client, lending(b))
    const args = {
      bookId: b.id,
      amountMinor: 5_000n,
      currency: 'EUR',
      date: '2026-03-02',
      description: 'Forgiven',
      counterpartyId: b.tom.id,
      requestId: randomUUID(),
    }
    const first = await recordWriteOff(user.client, args)
    expect(await recordWriteOff(user.client, args)).toBe(first)
  })
})

describe('a repeated repayment', () => {
  it('is answered even though nothing is owed any more', async () => {
    const b = await createBook(user)
    await recordLend(user.client, lending(b))
    const args = { ...lending(b, { requestId: randomUUID() }), direction: 'in' as const }
    const first = await recordRepayment(user.client, args)
    expect(await recordRepayment(user.client, args)).toBe(first)
  })
})

describe('reversals and edits', () => {
  it('answer a repeated reversal with the reversal, not "already reversed"', async () => {
    const b = await createBook(user)
    const id = await recordLend(user.client, lending(b))
    const other = await recordLend(user.client, lending(b))
    const requestId = randomUUID()
    const reversal = await reverseEntry(user.client, id, { requestId })
    expect(await reverseEntry(user.client, id, { requestId })).toBe(reversal)
    await mismatch(reverseEntry(user.client, other, { requestId }))
    await expect(reverseEntry(user.client, id, { requestId: randomUUID() })).rejects.toThrow(
      /already reversed/,
    )
    expect(await entriesOf(b)).toHaveLength(3)
  })

  it('answer a repeated edit with both ids, and write nothing more', async () => {
    const b = await createBook(user)
    const id = await recordLend(user.client, lending(b))
    const replacement = { type: 'lend' as const, ...lending(b, { amountMinor: 700n }) }
    const requestId = randomUUID()
    const first = await editEntry(user.client, id, replacement, { requestId })
    expect(await editEntry(user.client, id, replacement, { requestId })).toEqual(first)
    await mismatch(
      editEntry(user.client, id, { ...replacement, amountMinor: 701n }, { requestId }),
    )
    expect(await entriesOf(b)).toHaveLength(3)
  })

  it('tell another user nothing through a request id', async () => {
    const requestId = randomUUID()
    await recordLend(user.client, lending(book, { requestId }))
    const stranger = await createUser()
    await expect(recordLend(stranger.client, lending(book, { requestId }))).rejects.toThrow(
      /not found/,
    )
  })
})
