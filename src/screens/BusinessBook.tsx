// The business book for one year: what came in, what went out, and every entry.
import { useQuery } from '@tanstack/react-query'
import { isoDate } from '../lib/dates.ts'
import { yearOf } from '../lib/entry.ts'
import { fetchBusinessEntries } from '../lib/history.ts'
import { formatMoney, type LedgerClient } from '../lib/ledger/index.ts'
import { fetchYearSummaries, type Setup } from '../lib/reports.ts'
import { withRunningBalance } from '../lib/statement.ts'
import { EntryRows } from '../ui/EntryRows.tsx'
import { Figure } from '../ui/Figure.tsx'
import { useReadBetweenSaves, yearKey } from '../useRecordEntry.ts'
import { Page } from './Person.tsx'

export const businessKey = (bookId: string, year: number) => ['business', bookId, year] as const

export function BusinessBook({
  client,
  setup,
  year: asked,
}: {
  client: LedgerClient
  setup: Setup
  year: number | undefined
}) {
  const book = setup.books.find((b) => b.kind === 'fie')
  const thisYear = yearOf(isoDate(), book?.fiscalYearStartMonth ?? 1)
  const year = asked ?? thisYear
  const between = useReadBetweenSaves()

  const summary = useQuery({
    queryKey: yearKey(book?.id ?? '', year),
    queryFn: () => fetchYearSummaries(client, book!.id, year),
    enabled: (query) => book !== undefined && between(query),
  })
  const entries = useQuery({
    queryKey: businessKey(book?.id ?? '', year),
    queryFn: () => fetchBusinessEntries(client, book!, year),
    enabled: (query) => book !== undefined && between(query),
  })

  if (!book) {
    return (
      <Page title="Business">
        <p className="text-muted">There is no business book.</p>
      </Page>
    )
  }

  const totals = summary.data?.length
    ? summary.data
    : [{ currency: book.baseCurrency, incomeMinor: 0n, expenseMinor: 0n, netMinor: 0n }]
  // Newest first, in the order they were recorded.
  const rows = entries.data ? withRunningBalance(entries.data) : undefined
  const from = `#/business/${year}`

  return (
    <Page title="Business">
      <nav aria-label="Year" className="mb-3 flex items-center justify-between">
        <a
          href={`#/business/${year - 1}`}
          aria-label={`${year - 1}`}
          className="flex min-h-11 min-w-16 items-center font-medium text-primary"
        >
          ‹ {year - 1}
        </a>
        <h2 className="font-display text-2xl font-semibold" data-testid="year">
          {year}
        </h2>
        {year < thisYear ? (
          <a
            href={`#/business/${year + 1}`}
            aria-label={`${year + 1}`}
            className="flex min-h-11 min-w-16 items-center justify-end font-medium text-primary"
          >
            {year + 1} ›
          </a>
        ) : (
          <span className="min-w-16" />
        )}
      </nav>

      <section aria-label="Year totals" className="rounded-card bg-tint p-5">
        {totals.map((row) => (
          <div key={row.currency} data-testid="business-totals" className="flex items-end justify-between gap-3">
            <p className="text-sm text-muted">
              <span className="whitespace-nowrap">In {formatMoney(row.incomeMinor, row.currency)}</span>
              {' · '}
              <span className="whitespace-nowrap">Out {formatMoney(row.expenseMinor, row.currency)}</span>
            </p>
            <p className="text-right">
              <span className="block text-xs text-muted">Net</span>
              <Figure
                minor={row.netMinor}
                currency={row.currency}
                className={`text-2xl font-semibold ${row.netMinor < 0n ? 'text-negativeOnTint' : 'text-deep'}`}
              />
            </p>
          </div>
        ))}
      </section>

      <a
        href={`#/year/${year}`}
        className="mt-3 flex min-h-11 items-center font-medium text-primary"
      >
        Closing figures, export and lock for {year} ›
      </a>

      <section aria-label="Entries" className="mt-5">
        <h2 className="font-display text-xl font-semibold">Entries</h2>
        {!rows ? (
          <p role="status" className="mt-2 text-muted">
            {entries.error ? 'Could not load the entries.' : 'Loading…'}
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-2 text-muted">Nothing recorded in {year} yet.</p>
        ) : (
          <EntryRows rows={rows} among={rows} from={from} />
        )}
      </section>
    </Page>
  )
}
