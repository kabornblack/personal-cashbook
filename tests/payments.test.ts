// "I paid them" and "They paid me": the database decides what to call them.
// The device's idea of the balance may be out of date, and must never make a
// save fail that the true balance allows.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type PaymentArgs,
  recordOpeningBalanceForNewPerson,
  recordPayment,
  recordRepayment,
  REQUEST_MISMATCH,
} from '../src/lib/ledger/index.ts'
import { createBook, createUser, must, pool, type TestBook, type User } from './helpers.ts'

let user: User
let book: TestBook

beforeAll(async () => {
  user = await createUser()
  book = await createBook(user)
})
afterAll(() => pool.end())

const paying = (
  person: { id: string },
  direction: PaymentArgs['direction'],
  amountMinor: bigint,
  extra: Partial<PaymentArgs> = {},
): PaymentArgs => ({
  bookId: book.id,
  direction,
  amountMinor,
  currency: 'EUR',
  date: '2026-03-01',
  counterpartyId: person.id,
  accountId: book.defaultAccount,
  requestId: randomUUID(),
  ...extra,
})

async function entry(id: string) {
  return must(
    await user.client
      .from('entries')
      .select('kind, description, counterparty_id, postings(amount_minor::text, account_id)')
      .eq('id', id)
      .single(),
  )
}

async function owes(person: { id: string }) {
  const rows = must(
    await user.client
      .from('v_counterparty_balances')
      .select('balance_minor::text')
      .eq('counterparty_id', person.id),
  )
  return BigInt(rows[0]?.balance_minor ?? '0')
}

describe('record_payment', () => {
  it('is a loan, then a repayment, then a borrowing, from the balance it finds', async () => {
    const ann = await book.counterparty('Ann')

    const first = await entry(await recordPayment(user.client, paying(ann, 'to_them', 5_000n)))
    expect(first).toMatchObject({ kind: 'lend', description: 'Lent to Ann' })
    expect(await owes(ann)).toBe(5_000n)

    const second = await entry(await recordPayment(user.client, paying(ann, 'from_them', 2_000n)))
    expect(second).toMatchObject({ kind: 'repayment_in', description: 'Ann paid you back' })
    expect(await owes(ann)).toBe(3_000n)

    // More than is owed turns the debt round; it is still a repayment.
    const third = await entry(await recordPayment(user.client, paying(ann, 'from_them', 4_000n)))
    expect(third).toMatchObject({ kind: 'repayment_in' })
    expect(await owes(ann)).toBe(-1_000n)

    const fourth = await entry(await recordPayment(user.client, paying(ann, 'from_them', 500n)))
    expect(fourth).toMatchObject({ kind: 'borrow', description: 'Borrowed from Ann' })
    const fifth = await entry(await recordPayment(user.client, paying(ann, 'to_them', 1_500n)))
    expect(fifth).toMatchObject({ kind: 'repayment_out', description: 'You paid Ann back' })
    expect(await owes(ann)).toBe(0n)
  })

  it('does not refuse what a stale balance on the device would have', async () => {
    // The device thinks Bo owes €100, so it would have sent a repayment from him.
    // In truth nothing is owed: the old call is refused, the new one is a borrowing.
    const bo = await book.counterparty('Bo')
    await expect(
      recordRepayment(user.client, {
        bookId: book.id,
        direction: 'in',
        amountMinor: 1_000n,
        currency: 'EUR',
        date: '2026-03-01',
        description: 'Bo paid you back',
        counterpartyId: bo.id,
        accountId: book.defaultAccount,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining('owe you nothing') })

    const borrowed = await entry(await recordPayment(user.client, paying(bo, 'from_them', 1_000n)))
    expect(borrowed).toMatchObject({ kind: 'borrow', description: 'Borrowed from Bo' })
    expect(await owes(bo)).toBe(-1_000n)

    // The other way round: the device thinks Cy owes nothing and would have sent a
    // loan, but you owe Cy. It is recorded as the repayment it is.
    const cy = await book.counterparty('Cy')
    await recordPayment(user.client, paying(cy, 'from_them', 3_000n))
    const repaid = await entry(await recordPayment(user.client, paying(cy, 'to_them', 3_000n)))
    expect(repaid).toMatchObject({ kind: 'repayment_out', description: 'You paid Cy back' })
    expect(await owes(cy)).toBe(0n)
  })

  it('changes the balance the same way whatever it ends up called', async () => {
    const di = await book.counterparty('Di')
    const id = await recordPayment(user.client, paying(di, 'to_them', 700n))
    const { postings } = await entry(id)
    expect(
      postings.map((p) => [p.account_id, p.amount_minor]).sort(),
    ).toEqual(
      [
        [di.accountId, '700'],
        [book.defaultAccount, '-700'],
      ].sort(),
    )
  })

  it('answers a repeat with what it wrote, and refuses the same id for something else', async () => {
    const ed = await book.counterparty('Ed')
    const args = paying(ed, 'to_them', 1_100n)
    const once = await recordPayment(user.client, args)
    expect(await recordPayment(user.client, args)).toBe(once)
    expect(await owes(ed)).toBe(1_100n)
    await expect(
      recordPayment(user.client, { ...args, amountMinor: 1_200n }),
    ).rejects.toMatchObject({ code: REQUEST_MISMATCH })
  })

  it('still refuses what is impossible', async () => {
    const fay = await book.counterparty('Fay')
    await expect(
      recordPayment(user.client, paying(fay, 'sideways' as PaymentArgs['direction'], 100n)),
    ).rejects.toMatchObject({ message: expect.stringContaining('direction') })
    await expect(recordPayment(user.client, paying(fay, 'to_them', 0n))).rejects.toThrow()
    await expect(
      recordPayment(user.client, paying({ id: randomUUID() }, 'to_them', 100n)),
    ).rejects.toThrow()
    // Someone else's book is not found.
    const other = await createUser()
    await expect(
      recordPayment(other.client, paying(fay, 'to_them', 100n)),
    ).rejects.toThrow()
    expect(await owes(fay)).toBe(0n)
  })
})

describe('record_opening_balance_for_new_person', () => {
  const people = async (name: string) =>
    must(await user.client.from('counterparties').select('id').eq('name', name))

  const args = (name: string, extra = {}) => {
    const personId = randomUUID()
    return {
      bookId: book.id,
      personId,
      personName: name,
      counterpartyId: personId,
      direction: 'owed_to_you' as const,
      amountMinor: 20_000n,
      currency: 'EUR',
      date: '2026-01-05',
      description: `Earlier debt from ${name}`,
      requestId: randomUUID(),
      ...extra,
    }
  }

  it('creates the person and the debt together', async () => {
    const a = args('Gus')
    const id = await recordOpeningBalanceForNewPerson(user.client, a)
    expect(await entry(id)).toMatchObject({ kind: 'adjustment', counterparty_id: a.personId })
    expect(await people('Gus')).toHaveLength(1)
    expect(await owes({ id: a.personId })).toBe(20_000n)
  })

  it('saves the phone number with the person, and a repeat changes nothing', async () => {
    const a = args('Pia', { personPhone: '+37255551234' })
    const id = await recordOpeningBalanceForNewPerson(user.client, a)
    expect(await recordOpeningBalanceForNewPerson(user.client, a)).toBe(id)
    const [row] = must(await user.client.from('counterparties').select('phone').eq('id', a.personId))
    expect(row!.phone).toBe('+37255551234')
  })

  it('refuses a malformed phone number, and then records nothing at all', async () => {
    for (const phone of ['5555 1234', '+12', '+37255551234x']) {
      const a = args('Rex', { personPhone: phone })
      await expect(recordOpeningBalanceForNewPerson(user.client, a)).rejects.toThrow(/phone number/)
    }
    expect(await people('Rex')).toHaveLength(0)
  })

  it('works without a phone number', async () => {
    const a = args('Una')
    await recordOpeningBalanceForNewPerson(user.client, a)
    const [row] = must(await user.client.from('counterparties').select('phone').eq('id', a.personId))
    expect(row!.phone).toBeNull()
  })

  it('leaves no one behind when the debt is refused', async () => {
    for (const bad of [
      { currency: 'eur' },
      { amountMinor: 0n },
      { direction: 'sideways' as 'owed_to_you' },
      { date: 'not a date' },
    ]) {
      await expect(
        recordOpeningBalanceForNewPerson(user.client, args('Hal', bad)),
      ).rejects.toThrow()
    }
    await expect(
      recordOpeningBalanceForNewPerson(user.client, args('   ')),
    ).rejects.toThrow()
    expect(await people('Hal')).toEqual([])
    expect(await people('   ')).toEqual([])
  })

  it('answers a repeat with the same entry, and adds no second person', async () => {
    const a = args('Ida')
    const once = await recordOpeningBalanceForNewPerson(user.client, a)
    expect(await recordOpeningBalanceForNewPerson(user.client, a)).toBe(once)
    expect(await people('Ida')).toHaveLength(1)
    expect(await owes({ id: a.personId })).toBe(20_000n)
    await expect(
      recordOpeningBalanceForNewPerson(user.client, { ...a, amountMinor: 1n }),
    ).rejects.toMatchObject({ code: REQUEST_MISMATCH })
  })

  it('cannot take a person id that belongs to someone else', async () => {
    const other = await createUser()
    const theirs = await createBook(other)
    const stolen = args('Jo', { personId: theirs.tom.id, counterpartyId: theirs.tom.id })
    await expect(recordOpeningBalanceForNewPerson(user.client, stolen)).rejects.toThrow()
    expect(await people('Jo')).toEqual([])
  })
})
