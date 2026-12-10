// The year: closing figures on a cash basis, the export, and the lock. The lock is
// offered only after an export, so that what is frozen is what was handed over.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { dayLabel, isoDate } from '../lib/dates.ts'
import { download } from '../lib/download.ts'
import { yearOf } from '../lib/entry.ts'
import { csvOf, type ExportMeta, pdfOf } from '../lib/exporting.ts'
import { fetchYearExport } from '../lib/history.ts'
import { formatMoney, type LedgerClient } from '../lib/ledger/index.ts'
import { fetchYearSummaries, type Setup } from '../lib/reports.ts'
import { yearEnd } from '../lib/statement.ts'
import { Figure } from '../ui/Figure.tsx'
import { useReadBetweenSaves, yearKey } from '../useRecordEntry.ts'
import { Page } from './Person.tsx'

export function YearPage({
  client,
  setup,
  year: asked,
}: {
  client: LedgerClient
  setup: Setup
  year: number | undefined
}) {
  const book = setup.books.find((b) => b.kind === 'fie')
  const start = book?.fiscalYearStartMonth ?? 1
  const thisYear = yearOf(isoDate(), start)
  const year = asked ?? thisYear
  const cache = useQueryClient()
  const between = useReadBetweenSaves()
  const summary = useQuery({
    queryKey: yearKey(book?.id ?? '', year),
    queryFn: () => fetchYearSummaries(client, book!.id, year),
    enabled: (query) => book !== undefined && between(query),
  })
  const [exported, setExported] = useState<string[]>([])
  const [busy, setBusy] = useState<'csv' | 'pdf' | 'lock' | undefined>()
  const [error, setError] = useState<string>()
  const [removing, setRemoving] = useState(false)

  if (!book) {
    return (
      <Page title="Year">
        <p className="text-muted">There is no business book.</p>
      </Page>
    )
  }

  const totals = summary.data?.length
    ? summary.data
    : [
        {
          currency: book.baseCurrency,
          incomeMinor: 0n,
          expenseMinor: 0n,
          netMinor: 0n,
          priorPeriodIncomeMinor: 0n,
          priorPeriodExpenseMinor: 0n,
          priorPeriodNetMinor: 0n,
        },
      ]
  const end = yearEnd(year, start)
  const today = isoDate()
  const over = end < today
  const lockedThrough = book.lockedThrough ?? null
  const lockedHere = lockedThrough !== null && lockedThrough >= end
  const hasPrior = totals.some(
    (t) => t.priorPeriodIncomeMinor !== 0n || t.priorPeriodExpenseMinor !== 0n,
  )

  async function exportAs(kind: 'csv' | 'pdf') {
    setBusy(kind)
    setError(undefined)
    try {
      // Read fresh, so a file always matches the figures the database holds now.
      const [rows, fresh] = await Promise.all([
        fetchYearExport(client, book!, year),
        fetchYearSummaries(client, book!.id, year),
      ])
      const meta: ExportMeta = {
        bookName: book!.name,
        year,
        generatedOn: today,
        totals: fresh.length ? fresh : totals,
      }
      const name = `cashbook-${year}.${kind}`
      if (kind === 'csv') download(name, csvOf(rows), 'text/csv;charset=utf-8')
      else download(name, pdfOf(rows, meta), 'application/pdf')
      setExported((list) => (list.includes(name) ? list : [...list, name]))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the file.')
    } finally {
      setBusy(undefined)
    }
  }

  async function setLock(date: string | null) {
    setBusy('lock')
    setError(undefined)
    try {
      const { data, error: failed } = await client
        .from('books')
        .update({ locked_through_date: date })
        .eq('id', book!.id)
        .select('id')
      if (failed) throw failed
      if (data.length === 0) throw new Error('The book was not found.')
      await cache.invalidateQueries({ queryKey: ['setup'] })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the lock.')
    } finally {
      setBusy(undefined)
    }
  }

  const button =
    'flex min-h-12 w-full items-center justify-center rounded-full font-semibold disabled:opacity-60'

  return (
    <Page title="Year" back="#/business">
      <nav aria-label="Year" className="mb-3 flex items-center justify-between">
        <a
          href={`#/year/${year - 1}`}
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
            href={`#/year/${year + 1}`}
            aria-label={`${year + 1}`}
            className="flex min-h-11 min-w-16 items-center justify-end font-medium text-primary"
          >
            {year + 1} ›
          </a>
        ) : (
          <span className="min-w-16" />
        )}
      </nav>

      <section aria-label="Closing figures" className="rounded-card bg-tint p-5">
        {!summary.data ? (
          <p role="status" className="text-sm text-muted">
            {summary.error ? 'Could not load the year.' : 'Loading…'}
          </p>
        ) : (
          totals.map((t) => (
            <div key={t.currency} data-testid="closing" className="mb-3 last:mb-0">
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                <dt className="text-muted">Money in</dt>
                <dd className="text-right font-medium">{formatMoney(t.incomeMinor, t.currency)}</dd>
                <dt className="text-muted">Money out</dt>
                <dd className="text-right font-medium">{formatMoney(t.expenseMinor, t.currency)}</dd>
              </dl>
              <p className="mt-2 flex items-end justify-between border-t border-line pt-2">
                <span className="text-sm text-muted">Net</span>
                <Figure
                  minor={t.netMinor}
                  currency={t.currency}
                  className={`text-3xl font-semibold ${t.netMinor < 0n ? 'text-negativeOnTint' : 'text-deep'}`}
                />
              </p>
              {t.priorPeriodIncomeMinor !== 0n || t.priorPeriodExpenseMinor !== 0n ? (
                <p data-testid="prior" className="mt-2 text-sm text-deep">
                  Includes {formatMoney(t.priorPeriodNetMinor, t.currency)} of prior-year adjustments:
                  corrections made in {year} to entries from an earlier year. In{' '}
                  {formatMoney(t.priorPeriodIncomeMinor, t.currency)}, out{' '}
                  {formatMoney(t.priorPeriodExpenseMinor, t.currency)}.
                </p>
              ) : null}
            </div>
          ))
        )}
        <p className="mt-2 text-xs text-muted">
          Cash basis: each entry counts on its own date, when the money moved.
          {!hasPrior && ' No prior-year adjustments are included.'}
        </p>
      </section>

      <section aria-label="Export" className="mt-5">
        <h2 className="font-display text-xl font-semibold">Export</h2>
        <p className="mt-1 text-sm text-muted">
          Every numbered entry of {year}, nothing left out: opening balances, write-offs, and
          entries that were cancelled or replaced, marked as such. Each has its number, date,
          source document, accounts, amount and description. These are your own figures for you
          and your accountant; they are not a tax filing or an annual report.
        </p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            className={`${button} bg-primary text-surface active:bg-deep`}
            disabled={busy !== undefined}
            onClick={() => exportAs('csv')}
          >
            {busy === 'csv' ? 'Making…' : 'Download CSV'}
          </button>
          <button
            type="button"
            className={`${button} bg-primary text-surface active:bg-deep`}
            disabled={busy !== undefined}
            onClick={() => exportAs('pdf')}
          >
            {busy === 'pdf' ? 'Making…' : 'Download PDF'}
          </button>
        </div>
        {exported.length > 0 && (
          <p role="status" className="mt-2 text-sm text-positive">
            Made {exported.join(' and ')}.
          </p>
        )}
      </section>

      <section aria-label="Lock this year" className="mt-5">
        <h2 className="font-display text-xl font-semibold">Lock this year</h2>
        {lockedHere ? (
          <>
            <p className="mt-1 text-sm">
              The business book is locked through {dayLabel(lockedThrough!)}. Nothing can be added
              or moved to a date on or before it.
            </p>
            <p className="mt-1 text-sm text-muted">{WHAT_LOCK_IS}</p>
            {lockedThrough! > end ? null : removing ? (
              <div
                role="alertdialog"
                aria-label="Remove the lock"
                className="mt-3 rounded-card border border-negative bg-surface p-4"
              >
                <p className="text-sm font-medium">Remove the lock on {year}?</p>
                <p className="mt-1 text-sm">
                  Without the lock, entries dated in {year} can be added, changed or deleted again.
                  That can make the book differ from the CSV or PDF you already exported for{' '}
                  {year}. If you have given that export to anyone, or kept it as your record, keep
                  the lock.
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  <button
                    type="button"
                    className={`${button} bg-primary text-surface active:bg-deep`}
                    disabled={busy !== undefined}
                    onClick={() => setRemoving(false)}
                  >
                    Keep the lock
                  </button>
                  <button
                    type="button"
                    className={`${button} border border-negative text-negative`}
                    disabled={busy !== undefined}
                    onClick={() => {
                      void setLock(null).then(() => setRemoving(false))
                    }}
                  >
                    Remove the lock anyway
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={`${button} mt-3 border border-line`}
                disabled={busy !== undefined}
                onClick={() => setRemoving(true)}
              >
                Remove the lock
              </button>
            )}
          </>
        ) : !over ? (
          <p className="mt-1 text-sm text-muted">
            {year} has not ended yet. A year can be locked once it is over, from{' '}
            {dayLabel(isoDate(new Date(Date.parse(`${end}T12:00:00Z`) + 86_400_000)))}.
          </p>
        ) : exported.length === 0 ? (
          <p className="mt-1 text-sm text-muted">
            Download a copy first. You will be offered the lock after that, so that what you lock
            is what you handed over.
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm">
              You have made {exported.join(' and ')}. Lock {year} now?
            </p>
            <p className="mt-1 text-sm text-muted">{WHAT_LOCK_IS}</p>
            <p className="mt-1 text-sm text-muted">
              Locking {year} stops any entry being added or moved to {dayLabel(end)} or earlier. If
              you find a mistake in {year} afterwards, the correction is recorded in the current
              year, dated today, with a note of the date it corrects. So the {year} figures you
              exported stay as they are, and the correction shows as a prior-year adjustment.
            </p>
            <button
              type="button"
              className={`${button} mt-3 bg-primary text-surface active:bg-deep`}
              disabled={busy !== undefined}
              onClick={() => setLock(end)}
            >
              {busy === 'lock' ? 'Locking…' : `Lock ${year}`}
            </button>
          </>
        )}
      </section>

      {error && (
        <p role="alert" className="mt-3 text-sm text-negative">
          {error}
        </p>
      )}
    </Page>
  )
}

const WHAT_LOCK_IS =
  'The lock guards against accidents. You can remove it here at any time, so it does not prove that your records are unchanged.'
