// Entries as rows, for the statement and for the business book. One row per entry,
// newest first as given. The description is the server's, shown as stored.
import { dayLabel } from '../lib/dates.ts'
import { formatMoney } from '../lib/ledger/money.ts'
import { balanceWords, type EntryRow, isCancelled, standing, type StatementRow } from '../lib/statement.ts'

/** A plus only where the entry raised the figure; `shown` is what is written. */
const signed = (effect: bigint, shown: bigint, currency: string) =>
  `${effect > 0n ? '+' : ''}${formatMoney(shown, currency)}`

export function EntryRows({
  rows,
  among,
  from,
  running = false,
}: {
  rows: readonly (EntryRow | StatementRow)[]
  /** Everything in the list, so that a row can name the entry that cancels it. */
  among: readonly EntryRow[]
  /** Where "back" goes from an entry's page. */
  from: string
  /** Show the balance after each entry (the person statement). */
  running?: boolean
}) {
  return (
    <ul className="divide-y divide-line">
      {rows.map((row) => {
        const note = standing(row, among)
        const cancelled = isCancelled(row)
        const tone =
          row.effectMinor > 0n ? 'text-positive' : row.effectMinor < 0n ? 'text-negative' : 'text-muted'
        return (
          <li key={row.id} data-testid={`entry-${row.number}`}>
            <a
              href={`#/entry/${row.id}?from=${encodeURIComponent(from)}`}
              className="flex min-h-16 items-center gap-3 py-2 active:bg-tint"
            >
              {/* Its own date and number, always in the same place. */}
              <div className="w-14 shrink-0 text-xs leading-tight" data-testid={`date-${row.number}`}>
                <p className="font-medium text-ink">{dayLabel(row.date)}</p>
                <p className="text-muted">entry {row.number}</p>
              </div>
              <div className="min-w-0 flex-1">
                <p className={`truncate font-medium ${cancelled ? 'text-muted' : ''}`}>
                  {row.description}
                </p>
                {row.category && <p className="truncate text-sm text-muted">{row.category}</p>}
                {note && <p className="truncate text-sm text-muted">{note}</p>}
              </div>
              <div className="text-right">
                <p className={`text-lg font-medium ${cancelled ? 'text-muted' : tone}`}>
                  {signed(row.effectMinor, row.shownMinor ?? row.effectMinor, row.currency)}
                </p>
                {running && 'balanceAfterMinor' in row && (
                  <p className="text-xs text-muted">
                    {balanceWords(row.balanceAfterMinor, row.currency)}
                  </p>
                )}
              </div>
            </a>
          </li>
        )
      })}
    </ul>
  )
}
