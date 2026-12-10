import { describe, expect, it } from 'vitest'
import { formatMoney } from './ledger/money.ts'
import {
  balanceWords,
  type EntryRow,
  position,
  reminderText,
  smsLink,
  standing,
  whatsappLink,
  withRunningBalance,
  yearBounds,
} from './statement.ts'

const eur = (m: bigint) => formatMoney(m, 'EUR')
const row = (number: number, effectMinor: bigint, extra: Partial<EntryRow> = {}): EntryRow => ({
  id: `e${number}`,
  number,
  date: '2026-03-01',
  recordedAt: '2026-03-01T10:00:00Z',
  description: 'x',
  kind: 'lend',
  note: null,
  sourceDocRef: null,
  reverses: null,
  reversedBy: null,
  replaces: null,
  currency: 'EUR',
  effectMinor,
  ...extra,
})

describe('withRunningBalance', () => {
  it('runs in recording order and lists newest first', () => {
    // Given out of order: the balance follows the entry numbers.
    const out = withRunningBalance([row(2, -200n), row(3, 50n), row(1, 500n)])
    expect(out.map((r) => [r.number, r.balanceAfterMinor])).toEqual([
      [3, 350n],
      [2, 300n],
      [1, 500n],
    ])
  })

  it('counts a cancelled entry and its cancellation, which net to nothing', () => {
    const out = withRunningBalance([row(1, 500n), row(2, -500n)])
    expect(out[0]!.balanceAfterMinor).toBe(0n)
  })

  it('keeps one balance per currency', () => {
    const out = withRunningBalance([row(1, 100n), row(2, 7n, { currency: 'USD' })])
    expect(out.map((r) => [r.currency, r.balanceAfterMinor])).toEqual([
      ['USD', 7n],
      ['EUR', 100n],
    ])
  })
})

describe('words', () => {
  it('states a position as a sentence', () => {
    expect(position('Tom', [{ currency: 'EUR', balanceMinor: 45_000n }])).toEqual([
      `Tom owes you ${eur(45_000n)}`,
    ])
    expect(position('Tom', [{ currency: 'EUR', balanceMinor: -18_000n }])).toEqual([
      `You owe Tom ${eur(18_000n)}`,
    ])
    expect(position('Tom', [])).toEqual(['Settled'])
    expect(position('Tom', [{ currency: 'EUR', balanceMinor: 0n }])).toEqual(['Settled'])
  })

  it('words a balance after an entry', () => {
    expect(balanceWords(500n, 'EUR')).toBe(`they owe you ${eur(500n)}`)
    expect(balanceWords(-500n, 'EUR')).toBe(`you owe them ${eur(500n)}`)
    expect(balanceWords(0n, 'EUR')).toBe('settled')
  })
})

describe('standing', () => {
  const original = row(1, 500n, { reversedBy: 'e2' })
  const reversal = row(2, -500n, { reverses: 'e1' })
  const replacement = row(3, 50n, { replaces: 'e1' })

  it('marks a deleted entry and the entry that cancels it', () => {
    const among = [original, reversal]
    expect(standing(original, among)).toBe('Cancelled by entry 2')
    expect(standing(reversal, among)).toBe('Cancels entry 1')
  })

  it('says an entry was changed when something replaces it', () => {
    const among = [original, reversal, replacement]
    expect(standing(original, among)).toBe('Changed: now entry 3')
    expect(standing(replacement, among)).toBe('Replaces entry 1')
  })

  it('says nothing about an ordinary entry', () => {
    expect(standing(row(9, 1n), [])).toBeNull()
  })
})

describe('reminders', () => {
  it('words one message for both channels, and encodes it', () => {
    const text = reminderText('Tom', 12_000n, 'EUR')
    expect(text).toContain('Tom')
    expect(text).toContain(eur(12_000n))
    expect(whatsappLink('+372 5555 1234', text)).toBe(
      `https://wa.me/37255551234?text=${encodeURIComponent(text)}`,
    )
    expect(whatsappLink(null, text).startsWith('https://wa.me/?text=')).toBe(true)
    expect(smsLink('+372 5555 1234', text)).toBe(`sms:+37255551234?&body=${encodeURIComponent(text)}`)
  })
})

describe('yearBounds', () => {
  it('spans a calendar year, or a fiscal year that starts later', () => {
    expect(yearBounds(2026, 1)).toEqual({ from: '2026-01-01', to: '2027-01-01' })
    expect(yearBounds(2026, 4)).toEqual({ from: '2026-04-01', to: '2027-04-01' })
  })
})
