import { formatMoneyParts } from '../lib/ledger/index.ts'

/**
 * A large money figure in Fraunces. Digits sit in equal cells so columns line up
 * and nothing jitters while typing; screen readers get the plain text.
 */
export function Figure({
  minor,
  currency,
  className = '',
  fractionClassName = '',
}: {
  minor: bigint
  currency: string
  className?: string
  fractionClassName?: string
}) {
  const { whole, fraction, text } = formatMoneyParts(minor, currency)
  const cells = (part: string) =>
    Array.from(part, (char, i) =>
      /\d/.test(char) ? (
        <span key={i} className="figure-digit">
          {char}
        </span>
      ) : (
        char
      ),
    )
  return (
    <span className={`figure ${className}`}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {cells(whole.before)}
        <span className={fractionClassName}>{cells(fraction)}</span>
        {cells(whole.after)}
      </span>
    </span>
  )
}
