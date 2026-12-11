// One recorded entry: what it says, what happened to it, and how to correct it.
// Edit and Delete go through editEntry and reverseEntry; nothing here builds a
// posting. A corrected entry is never hidden: the page says it was changed or
// deleted, and links to what replaced it.
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { dayLabel } from '../lib/dates.ts'
import { draftOf } from '../lib/entry.ts'
import { fetchEntryDetail, type EntryDetail } from '../lib/history.ts'
import { formatMoney, type LedgerClient, reverseEntry } from '../lib/ledger/index.ts'
import type { Setup } from '../lib/reports.ts'
import { Page } from './Person.tsx'

export const entryKey = (id: string) => ['entry', id] as const

/**
 * After a correction the lists and the entry itself are thrown away, not merely
 * marked old: a list shown from before the correction would, for a moment, say the
 * mistake had never been fixed. The figures are read again at once.
 */
export async function afterCorrection(cache: QueryClient) {
  for (const key of ['statement', 'business', 'entry', 'recent']) cache.removeQueries({ queryKey: [key] })
  await cache.invalidateQueries()
}

/** Only a hash, so a link in the address can never point off the app. */
export const backTo = (route: string): string => {
  const from = new URLSearchParams(route.split('?')[1] ?? '').get('from')
  return from?.startsWith('#/') ? from : '#/'
}

const link = (id: string, from: string) => `#/entry/${id}?from=${encodeURIComponent(from)}`

/** What the entry's own page says about its history, in a sentence. */
function history(d: EntryDetail, from: string): React.ReactNode {
  if (d.reversedBy && d.replacedBy) {
    return (
      <>
        This entry was changed. It was replaced by{' '}
        <a className="font-medium text-primary underline" href={link(d.replacedBy.id, from)}>
          entry {d.replacedBy.number}
        </a>
        , and the original stays in the history.
      </>
    )
  }
  if (d.reversedBy) {
    return (
      <>
        This entry was deleted. It stays in the history, cancelled by{' '}
        {d.reversal ? (
          <a className="font-medium text-primary underline" href={link(d.reversal.id, from)}>
            entry {d.reversal.number}
          </a>
        ) : (
          'a later entry'
        )}
        .
      </>
    )
  }
  if (d.reverses) {
    return (
      <>
        This entry cancels{' '}
        {d.original ? (
          <a className="font-medium text-primary underline" href={link(d.original.id, from)}>
            entry {d.original.number}
          </a>
        ) : (
          'an earlier entry'
        )}
        .
      </>
    )
  }
  if (d.replaces) {
    return (
      <>
        This entry replaces{' '}
        {d.original ? (
          <a className="font-medium text-primary underline" href={link(d.original.id, from)}>
            entry {d.original.number}
          </a>
        ) : (
          'an earlier entry'
        )}
        , which was changed.
      </>
    )
  }
  return null
}

export function EntryPage({
  client,
  setup,
  id,
  route,
}: {
  client: LedgerClient
  setup: Setup
  id: string
  route: string
}) {
  const back = backTo(route)
  const here = `#/entry/${id}?from=${encodeURIComponent(back)}`
  const cache = useQueryClient()
  const detail = useQuery({ queryKey: entryKey(id), queryFn: () => fetchEntryDetail(client, id) })
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // One tap of Delete is one decision, however many times it is sent.
  const requestId = useRef(crypto.randomUUID())

  if (!detail.data) {
    return (
      <Page title="Entry" back={back}>
        <p role="status" className="text-muted">
          {detail.isSuccess ? 'This entry was not found.' : detail.error ? 'Could not load it.' : 'Loading…'}
        </p>
      </Page>
    )
  }
  const d = detail.data
  const live = d.reversedBy === null && d.reverses === null
  const editable = live && draftOf(d, setup) !== undefined
  const locked = d.lockedThrough !== null && d.date <= d.lockedThrough
  const note = history(d, here)

  async function remove() {
    setBusy(true)
    setError(undefined)
    try {
      await reverseEntry(client, id, { requestId: requestId.current })
      await afterCorrection(cache)
      window.location.hash = back
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete it.')
      setBusy(false)
    }
  }

  const facts: Array<[string, string | undefined]> = [
    ['Date', dayLabel(d.date)],
    ['Entry number', String(d.number)],
    [d.person ? 'Person' : 'Category', d.person?.name ?? d.category],
    ['Note', d.note ?? undefined],
    ['Source document', d.sourceDocRef ?? undefined],
    ['Recorded', new Date(d.recordedAt).toLocaleString()],
  ]

  return (
    <Page title={`Entry ${d.number}`} back={back}>
      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-xl font-semibold" data-testid="description">
          {d.description}
        </h2>
        <p className="mt-1 text-3xl font-semibold" data-testid="amount">
          {formatMoney(d.amountMinor, d.currency)}
        </p>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {facts
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="text-right">{value}</dd>
              </div>
            ))}
        </dl>
      </section>

      {note && (
        <p role="note" className="mt-3 rounded-card bg-tint p-4 text-sm text-deep">
          {note}
        </p>
      )}

      {live && locked && (
        <p role="note" className="mt-3 rounded-card border border-line p-4 text-sm text-muted">
          This entry is in a period you locked (through {dayLabel(d.lockedThrough!)}). Deleting it
          records a cancellation dated today, and says which date it cancels. Editing it needs a
          new date after the lock. The lock guards against accidents; it does not prove your
          records are unchanged.
        </p>
      )}

      {live && (
        <div className="mt-4 flex gap-2">
          {editable && (
            <a
              href={`#/edit/${id}?from=${encodeURIComponent(back)}`}
              className="flex min-h-11 flex-1 items-center justify-center rounded-full border border-primary font-semibold text-primary"
            >
              Edit
            </a>
          )}
          <button
            type="button"
            className="min-h-11 flex-1 rounded-full border border-negative font-semibold text-negative"
            onClick={() => setConfirming(true)}
            disabled={busy}
          >
            Delete
          </button>
        </div>
      )}
      {live && !editable && (
        <p className="mt-2 text-sm text-muted">
          This kind of entry can be deleted but not edited here.
        </p>
      )}

      {confirming && live && (
        <div role="alertdialog" aria-label="Delete this entry?" className="mt-3 rounded-card border border-negative p-4">
          <p className="text-sm">
            Delete this entry? It stays in the history as cancelled, and your figures go back to
            what they were before it.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="min-h-11 flex-1 rounded-full bg-negative font-semibold text-surface disabled:opacity-60"
              onClick={remove}
              disabled={busy}
            >
              {busy ? 'Deleting…' : 'Yes, delete it'}
            </button>
            <button
              type="button"
              className="min-h-11 flex-1 rounded-full border border-line font-medium"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Keep it
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-negative">
          {error}
        </p>
      )}
    </Page>
  )
}
