/**
 * The keypad's amount, kept as integer minor units while it is typed. No text is
 * ever parsed into a number, and there is no float anywhere.
 */
export interface Amount {
  minor: bigint
  /** Decimal places typed so far; null while still typing the whole part. */
  decimals: number | null
}

export type Key = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '.' | 'back'

export const EMPTY: Amount = { minor: 0n, decimals: null }

// 999 999 999 in whole units: far beyond any real entry, well inside a bigint.
const MAX_WHOLE = 999_999_999n

/** `exponent` is the currency's number of decimal places. Invalid keys do nothing. */
export function press(amount: Amount, key: Key, exponent: number): Amount {
  const unit = 10n ** BigInt(exponent)
  const { minor, decimals } = amount

  if (key === '.') return exponent === 0 || decimals !== null ? amount : { minor, decimals: 0 }

  if (key === 'back') {
    if (decimals === null) return { minor: (minor / unit / 10n) * unit, decimals }
    if (decimals === 0) return { minor, decimals: null }
    const step = 10n ** BigInt(exponent - decimals + 1)
    return { minor: minor - (minor % step), decimals: decimals - 1 }
  }

  const digit = BigInt(key)
  if (decimals === null) {
    const whole = (minor / unit) * 10n + digit
    return whole > MAX_WHOLE ? amount : { minor: whole * unit, decimals }
  }
  if (decimals >= exponent) return amount
  return { minor: minor + digit * 10n ** BigInt(exponent - decimals - 1), decimals: decimals + 1 }
}

/** The keypad state that shows an existing amount, e.g. to retry a failed entry. */
export function amountOf(minor: bigint, exponent: number): Amount {
  const whole = minor % 10n ** BigInt(exponent) === 0n
  return { minor, decimals: whole ? null : exponent }
}
