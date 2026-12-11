// What the four choices turn into, and what the screen tells the user will happen.
import { describe, expect, it } from 'vitest'
import { bookKindOf, choiceOf, effect, shapeFor } from './entry.ts'
import { formatMoney } from './ledger/money.ts'

const eur = (minor: bigint) => formatMoney(minor, 'EUR')
const say = (
  shape: Parameters<typeof effect>[0]['shape'],
  balanceMinor: bigint,
  amountMinor: bigint,
  repayment?: 'in' | 'out',
) => effect({ shape, name: 'Tom', balanceMinor, amountMinor, repayment, currency: 'EUR', year: 2026 })

describe('shapeFor', () => {
  it('follows the balance, so the label never changes the figures', () => {
    expect(shapeFor('paid_them', 0n)).toBe('lent')
    expect(shapeFor('paid_them', 500n)).toBe('lent')
    expect(shapeFor('paid_them', -500n)).toBe('repaid')
    expect(shapeFor('paid_me', 0n)).toBe('borrow')
    expect(shapeFor('paid_me', -500n)).toBe('borrow')
    expect(shapeFor('paid_me', 500n)).toBe('repaid')
    expect(shapeFor('got_paid', 500n)).toBe('in')
    expect(shapeFor('spent', -500n)).toBe('out')
  })

  it('puts the user, not the shape, in charge of the book', () => {
    expect(bookKindOf('paid_them')).toBe('personal')
    expect(bookKindOf('paid_me')).toBe('personal')
    expect(bookKindOf('got_paid')).toBe('fie')
    expect(bookKindOf('spent')).toBe('fie')
    expect(bookKindOf('owed_to_you')).toBe('personal')
  })

  it('shows a failed entry under the choice that made it', () => {
    expect(choiceOf({ shape: 'lent' })).toBe('paid_them')
    expect(choiceOf({ shape: 'repaid', repayment: 'out' })).toBe('paid_them')
    expect(choiceOf({ shape: 'borrow' })).toBe('paid_me')
    expect(choiceOf({ shape: 'repaid', repayment: 'in' })).toBe('paid_me')
    expect(choiceOf({ shape: 'in' })).toBe('got_paid')
    expect(choiceOf({ shape: 'out' })).toBe('spent')
  })
})

describe('effect', () => {
  it('says what will happen to a person', () => {
    expect(say('lent', 0n, 5000n)).toBe(`Tom will owe you ${eur(5000n)}`)
    expect(say('borrow', 0n, 5000n)).toBe(`You will owe Tom ${eur(5000n)}`)
    expect(say('lent', -5000n, 5000n)).toBe('You and Tom will be square')
  })

  it('says what a repayment clears, leaves or turns around', () => {
    expect(say('repaid', -5000n, 3000n, 'out')).toBe(
      `This pays off ${eur(3000n)} of what you owe Tom, leaving ${eur(2000n)}`,
    )
    expect(say('repaid', -5000n, 5000n, 'out')).toBe('This clears what you owe Tom')
    expect(say('repaid', -5000n, 6000n, 'out')).toBe(
      `This clears what you owe Tom, and Tom will owe you ${eur(1000n)}`,
    )
    expect(say('repaid', 5000n, 5000n, 'in')).toBe('This clears what Tom owes you')
    expect(say('repaid', 5000n, 7000n, 'in')).toBe(
      `This clears what Tom owes you, and you will owe Tom ${eur(2000n)}`,
    )
  })

  it('names the year of business entries, not a book', () => {
    expect(say('in', 0n, 100n)).toBe('Recorded as business income for 2026')
    expect(say('out', 0n, 100n)).toBe('Recorded as a business expense for 2026')
  })

  it('shows where things stand before there is an amount', () => {
    expect(say('lent', 5000n, 0n)).toBe(`Tom owes you ${eur(5000n)}`)
  })
})

describe('the sentence under the amount, with no one chosen', () => {
  const none = (shape: Parameters<typeof effect>[0]['shape'], balanceMinor: bigint, amountMinor: bigint, repayment?: 'in' | 'out') =>
    effect({ shape, balanceMinor, amountMinor, repayment, currency: 'EUR', year: 2026 })

  it('never leaves a hole where the name goes', () => {
    for (const shape of ['lent', 'borrow', 'repaid', 'owed_to_you', 'owed_by_you'] as const) {
      for (const balance of [0n, 5000n, -5000n]) {
        for (const amount of [0n, 1000n, 5000n, 9000n]) {
          for (const repayment of [undefined, 'in', 'out'] as const) {
            const said = none(shape, balance, amount, repayment)
            expect(said, `${shape} ${balance} ${amount} ${repayment}`).toBe('Choose who')
          }
        }
      }
    }
  })

  it('names the person in every branch once one is chosen', () => {
    const named = (shape: Parameters<typeof effect>[0]['shape'], balanceMinor: bigint, amountMinor: bigint, repayment?: 'in' | 'out') =>
      effect({ shape, name: 'Tom', balanceMinor, amountMinor, repayment, currency: 'EUR', year: 2026 })
    for (const shape of ['lent', 'borrow', 'repaid', 'owed_to_you', 'owed_by_you'] as const) {
      for (const balance of [0n, 5000n, -5000n]) {
        for (const amount of [0n, 1000n, 5000n, 9000n]) {
          for (const repayment of [undefined, 'in', 'out'] as const) {
            const said = named(shape, balance, amount, repayment)
            expect(said).toContain('Tom')
            expect(said).not.toMatch(/ {2}|  $|\bYou and \b(?=will|are)/)
          }
        }
      }
    }
  })
})
