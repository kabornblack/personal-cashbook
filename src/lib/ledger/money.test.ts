import { describe, expect, it } from 'vitest'
import { fiscalYearOf } from '../reports.ts'
import { formatMoney, MoneyError, parseAmount, toDecimalString } from './money.ts'

describe('parseAmount', () => {
  it.each([
    ['0', 0n],
    ['12', 1200n],
    ['12.5', 1250n],
    ['12,50', 1250n],
    ['0.01', 1n],
    ['0.29', 29n], // 0.29 * 100 is 28.999999999999996 as a float
    ['  7,05 ', 705n],
    ['1 234 567,89', 123456789n],
    ['1 000', 100000n],
    ['90071992547409.93', 9007199254740993n],
  ])('reads %j', (input, expected) => {
    expect(parseAmount(input, 'EUR')).toBe(expected)
  })

  it.each([
    '', ' ', '.', '12.', '.5', '-1', '+1', '1.234', '1,234.50', '1.234,50',
    '1e3', '€5', '12 34', 'abc', '92233720368547758.08',
  ])('rejects %j rather than guessing', (input) => {
    expect(() => parseAmount(input, 'EUR')).toThrow(MoneyError)
  })

  it('follows the currency’s number of decimals', () => {
    expect(parseAmount('500', 'JPY')).toBe(500n)
    expect(() => parseAmount('500.5', 'JPY')).toThrow(MoneyError)
    expect(parseAmount('1.234', 'KWD')).toBe(1234n)
    expect(() => parseAmount('1', 'euro')).toThrow(MoneyError)
  })
})

describe('formatting', () => {
  it('writes plain decimal strings', () => {
    expect(toDecimalString(0n, 'EUR')).toBe('0.00')
    expect(toDecimalString(-5n, 'EUR')).toBe('-0.05')
    expect(toDecimalString(123456n, 'EUR')).toBe('1234.56')
    expect(toDecimalString(500n, 'JPY')).toBe('500')
    expect(toDecimalString(5n, 'KWD')).toBe('0.005')
  })

  it('formats for display without losing precision', () => {
    expect(formatMoney(123450n, 'EUR', 'en-IE')).toBe('€1,234.50')
    expect(formatMoney(-2000n, 'EUR', 'en-IE')).toBe('-€20.00')
    expect(formatMoney(9007199254740993n, 'EUR', 'en-IE')).toBe('€90,071,992,547,409.93')
  })

  it('round-trips', () => {
    for (const minor of [0n, 1n, 99n, 100n, 123456789012345678n]) {
      expect(parseAmount(toDecimalString(minor, 'EUR'), 'EUR')).toBe(minor)
    }
  })
})

describe('fiscalYearOf', () => {
  it('labels a fiscal year by the year it starts in', () => {
    expect(fiscalYearOf(new Date(2026, 0, 1), 1)).toBe(2026)
    expect(fiscalYearOf(new Date(2026, 2, 31), 4)).toBe(2025)
    expect(fiscalYearOf(new Date(2026, 3, 1), 4)).toBe(2026)
  })
})
