// The Add screen, filled in from a recorded entry. Saving reverses the original and
// records the replacement in one transaction (editEntry); the original stays.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { isoDate } from '../lib/dates.ts'
import { draftOf, replacementOf } from '../lib/entry.ts'
import { type EntryDetail, fetchEntryDetail } from '../lib/history.ts'
import { editEntry, type LedgerClient } from '../lib/ledger/index.ts'
import type { Person, Setup } from '../lib/reports.ts'
import { AddEntry } from './AddEntry.tsx'
import { afterCorrection, backTo, entryKey } from './EntryPage.tsx'
import { Page } from './Person.tsx'

/** The day after `iso`. */
function dayAfter(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return isoDate(new Date(y!, m! - 1, d! + 1))
}

export function EditEntry({
  client,
  setup,
  people,
  id,
  route,
}: {
  client: LedgerClient
  setup: Setup
  people: Person[]
  id: string
  route: string
}) {
  const back = backTo(route)
  const here = `#/entry/${id}?from=${encodeURIComponent(back)}`
  const cache = useQueryClient()
  const detail = useQuery({ queryKey: entryKey(id), queryFn: () => fetchEntryDetail(client, id) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const draft = useMemo(() => (detail.data ? initialFor(detail.data, setup) : undefined), [detail.data, setup])

  if (!detail.data || !draft) {
    return (
      <Page title="Edit entry" back={here}>
        <p role="status" className="text-muted">
          {detail.data ? 'This entry cannot be edited here.' : detail.error ? 'Could not load it.' : 'Loading…'}
        </p>
      </Page>
    )
  }
  const opening = draft.shape === 'owed_to_you' || draft.shape === 'owed_by_you'

  return (
    <AddEntry
      // A fresh screen once the entry has arrived.
      key={id}
      setup={setup}
      people={people}
      opening={opening}
      initial={draft}
      backHref={here}
      edit={{ busy, error }}
      onAddPerson={() => {}}
      onSave={async (changed) => {
        setBusy(true)
        setError(undefined)
        try {
          await editEntry(client, id, replacementOf(changed), { requestId: changed.requestId })
          await afterCorrection(cache)
          window.location.hash = back
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not save the change.')
          setBusy(false)
        }
      }}
    />
  )
}

/**
 * The entry as the Add screen opens it. In a locked period the original date cannot
 * be kept, so the replacement starts on the first day that can, and says what it
 * corrects: the original stays dated where it was.
 */
function initialFor(detail: EntryDetail, setup: Setup) {
  const draft = draftOf(detail, setup)
  if (!draft) return undefined
  if (detail.lockedThrough && detail.date <= detail.lockedThrough) {
    const first = dayAfter(detail.lockedThrough)
    const today = isoDate()
    const prefix = `Corrects entry ${detail.number}, dated ${detail.date}.`
    return {
      ...draft,
      date: today > first ? today : first,
      note: draft.note ? `${prefix} ${draft.note}` : prefix,
    }
  }
  return draft
}
