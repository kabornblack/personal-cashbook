import { describe, expect, it } from 'vitest'
import { type Amount, amountOf, EMPTY, type Key, press } from './amountPad.ts'
import { formatMoney, formatMoneyParts } from './ledger/money.ts'

const type = (keys: string, exponent = 2, from: Amount = EMPTY) =>
  [...keys].reduce(
    (amount, key) => press(amount, (key === '<' ? 'back' : key) as Key, exponent),
    from,
  )

describe('the keypad', () => {
  it.each([
    ['5', 500n],
    ['500', 50_000n],
    ['12.5', 1_250n],
    ['12.05', 1_205n],
    ['.5', 50n],
    ['0.07', 7n],
    // Exact where a float would not be.
    ['0.29', 29n],
    ['1.15', 115n],
  ])('typing %s gives %s minor units', (keys, minor) => {
    expect(type(keys).minor).toBe(minor)
  })

  it('ignores a third decimal, a second point and leading zeros', () => {
    expect(type('1.239').minor).toBe(123n)
    expect(type('1.2.3').minor).toBe(123n)
    expect(type('007').minor).toBe(700n)
  })

  it('deletes one keystroke at a time', () => {
    expect(type('12.34<').minor).toBe(1_230n)
    expect(type('12.34<<').minor).toBe(1_200n)
    expect(type('12.34<<<')).toEqual({ minor: 1_200n, decimals: null })
    expect(type('12.34<<<<').minor).toBe(100n)
    expect(type('12.34<<<<<<<')).toEqual(EMPTY)
    // A deleted decimal can be typed again.
    expect(type('12.34<5').minor).toBe(1_235n)
  })

  it('follows the currency’s decimal places', () => {
    expect(type('12.5', 0)).toEqual({ minor: 125n, decimals: null })
    expect(type('1.2345', 3).minor).toBe(1_234n)
  })

  it('stops before an absurd amount', () => {
    expect(type('9999999999').minor).toBe(99_999_999_900n)
  })

  it('can be reopened on an existing amount', () => {
    expect(type('<', 2, amountOf(1_250n, 2)).minor).toBe(1_250n - 0n)
    expect(type('<<', 2, amountOf(1_255n, 2)).minor).toBe(1_200n)
    expect(type('0', 2, amountOf(500n, 2)).minor).toBe(5_000n)
  })
})

describe('formatMoneyParts', () => {
  it.each(['en-US', 'et-EE', 'de-DE'])('splits %s output without changing it', (locale) => {
    for (const minor of [0n, 5n, -123_456_789n]) {
      const { whole, fraction, text } = formatMoneyParts(minor, 'EUR', locale)
      expect(text).toBe(formatMoney(minor, 'EUR', locale))
      expect(whole.before + fraction + whole.after).toBe(text)
      expect(fraction).toMatch(/^[.,]\d{2}$/)
    }
  })

  it('has no fraction for a currency without one', () => {
    expect(formatMoneyParts(500n, 'JPY', 'en-US')).toMatchObject({ fraction: '', text: '¥500' })
  })
})
