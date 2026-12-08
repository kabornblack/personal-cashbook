/**
 * Money is an integer count of minor units (cents) held in a bigint, plus an ISO
 * 4217 code. Nothing here converts to a JavaScript number: text is parsed into
 * digits and formatted back from digits.
 */

const INT8_MAX = 9_223_372_036_854_775_807n

// ISO 4217 currencies whose minor unit is not 1/100.
const EXPONENTS: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
  RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  CLF: 4, UYW: 4,
}

export class MoneyError extends Error {
  override name = 'MoneyError'
}

export function currencyExponent(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new MoneyError(`Not an ISO currency code: ${JSON.stringify(currency)}`)
  }
  return EXPONENTS[currency] ?? 2
}

/**
 * Parses what a person types ("12", "12.5", "12,50", "1 234,50") into minor
 * units. Strict on purpose: signs, thousands commas or dots, and more decimals
 * than the currency has are rejected, never rounded or guessed.
 */
export function parseAmount(input: string, currency: string): bigint {
  const exponent = currencyExponent(currency)
  // Spaces are accepted only as a thousands separator between digit groups.
  const text = input.trim().replace(/(?<=\d)[   ](?=\d{3}(?!\d))/g, '')
  const match = /^(\d+)(?:[.,](\d+))?$/.exec(text)
  if (!match) throw new MoneyError(`Not an amount: ${JSON.stringify(input)}`)

  const [, whole = '', fraction = ''] = match
  if (fraction.length > exponent) {
    throw new MoneyError(`${currency} allows at most ${exponent} decimal places`)
  }
  const minor = BigInt(whole + fraction.padEnd(exponent, '0'))
  if (minor > INT8_MAX) throw new MoneyError('Amount is too large')
  return minor
}

/** Minor units as a plain decimal string: -5n, 'EUR' -> "-0.05". For exports. */
export function toDecimalString(minor: bigint, currency: string): string {
  const exponent = currencyExponent(currency)
  const sign = minor < 0n ? '-' : ''
  const digits = (minor < 0n ? -minor : minor).toString().padStart(exponent + 1, '0')
  if (exponent === 0) return sign + digits
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`
}

function formatter(currency: string, locale: string | undefined) {
  const exponent = currencyExponent(currency)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  })
}

// Intl formats a decimal string exactly; it is never turned into a float.
const decimal = (minor: bigint, currency: string) =>
  toDecimalString(minor, currency) as Intl.StringNumericLiteral

/** Locale-aware display, e.g. "€1,234.50". */
export function formatMoney(minor: bigint, currency: string, locale?: string): string {
  return formatter(currency, locale).format(decimal(minor, currency))
}

/**
 * The same text as formatMoney, split so a screen can tone the decimals down:
 * whole.before + fraction + whole.after. The fraction includes its separator.
 */
export function formatMoneyParts(minor: bigint, currency: string, locale?: string) {
  const parts = formatter(currency, locale).formatToParts(decimal(minor, currency))
  const join = (list: Intl.NumberFormatPart[]) => list.map((p) => p.value).join('')
  const start = parts.findIndex((p) => p.type === 'decimal')
  const end = start < 0 ? parts.length : parts.findLastIndex((p) => p.type === 'fraction') + 1
  const cut = start < 0 ? parts.length : start
  return {
    whole: { before: join(parts.slice(0, cut)), after: join(parts.slice(end)) },
    fraction: join(parts.slice(cut, end)),
    text: join(parts),
  }
}
