// The signed-in app. Screens are chosen by the address's hash, so links are real
// links and the Android back button works, without a router dependency.
import { useQuery } from '@tanstack/react-query'
import { useCallback, useState, useSyncExternalStore } from 'react'
import { describeDraft, type Draft } from './lib/entry.ts'
import { formatMoney, type LedgerClient, LedgerError } from './lib/ledger/index.ts'
import { fetchPeople, fetchSetup } from './lib/reports.ts'
import { AddEntry } from './screens/AddEntry.tsx'
import { Home } from './screens/Home.tsx'
import { Settings } from './screens/Settings.tsx'
import { SettingsIcon } from './ui/parts.tsx'
import { peopleKey, useRecordEntry } from './useRecordEntry.ts'

const subscribe = (changed: () => void) => {
  window.addEventListener('hashchange', changed)
  return () => window.removeEventListener('hashchange', changed)
}

// The browser's own flag. TanStack Query assumes it is online until told
// otherwise, which is wrong for an app opened without a connection.
const connection = (changed: () => void) => {
  window.addEventListener('online', changed)
  window.addEventListener('offline', changed)
  return () => {
    window.removeEventListener('online', changed)
    window.removeEventListener('offline', changed)
  }
}

interface Failure {
  draft: Draft
  message: string
}

export function Shell({ client }: { client: LedgerClient }) {
  const route = useSyncExternalStore(subscribe, () => window.location.hash)
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => fetchSetup(client) })
  const people = useQuery({ queryKey: peopleKey, queryFn: () => fetchPeople(client) })
  const [failures, setFailures] = useState<Failure[]>([])
  const [retry, setRetry] = useState<Draft>()

  const failed = useCallback((draft: Draft, error: Error) => {
    // An error code means the database refused it. Without one, the answer was
    // lost on the way and the entry may or may not have been written.
    const refused = error instanceof LedgerError && Boolean(error.code)
    const what = `${describeDraft(draft)}, ${formatMoney(draft.amountMinor, draft.currency)}`
    const message = refused
      ? `Not saved: ${what}. ${error.message}`
      : `Could not save ${what}. Check your connection, and check the figures before trying again.`
    setFailures((list) => [...list, { draft, message }])
  }, [])
  const entry = useRecordEntry(client, failed)

  const drop = (failure: Failure) => setFailures((list) => list.filter((f) => f !== failure))
  const alerts = failures.map((failure, i) => (
    <div key={i} role="alert" className="mb-3 rounded-card border border-negative bg-surface p-4">
      <p className="text-sm">{failure.message}</p>
      <div className="mt-1 flex gap-4">
        <button
          type="button"
          className="min-h-11 font-semibold text-primary"
          onClick={() => {
            drop(failure)
            setRetry(failure.draft)
            window.location.hash = failure.draft.shape.startsWith('owed') ? '/opening' : '/add'
          }}
        >
          Try again
        </button>
        <button type="button" className="min-h-11 text-muted" onClick={() => drop(failure)}>
          Dismiss
        </button>
      </div>
    </div>
  ))

  // Without a connection a query waits or retries for a long while, which must
  // not read as "Loading…".
  const online = useSyncExternalStore(connection, () => navigator.onLine)
  const offline = !online || setup.fetchStatus === 'paused' || people.fetchStatus === 'paused'
  const error = setup.error ?? people.error
  const unavailable = offline ? 'No connection' : error ? 'Could not load your books' : undefined

  if (route === '#/settings') return <Settings client={client} />

  if (route === '#/add' || route === '#/opening') {
    const opening = route === '#/opening'
    return (
      <>
        {alerts.length > 0 && <div className="mx-auto max-w-md px-screen pt-3">{alerts}</div>}
        <AddEntry
          // A fresh screen for each route and for each retry.
          key={`${route}:${retry ? 'retry' : 'new'}`}
          client={client}
          setup={setup.data}
          people={people.data}
          opening={opening}
          initial={retry}
          unavailable={unavailable}
          onSave={(draft) => {
            entry.mutate(draft)
            if (!opening) {
              setRetry(undefined)
              // Replace, so "back" from Home does not reopen a saved entry.
              window.location.replace('#/')
            }
          }}
        />
      </>
    )
  }

  return (
    <main className="mx-auto max-w-md px-screen pt-[max(env(safe-area-inset-top),0.5rem)] pb-28">
      <header className="mb-3 flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Cashbook</h1>
        <a
          href="#/settings"
          aria-label="Settings"
          className="flex size-11 items-center justify-center text-muted"
        >
          <SettingsIcon />
        </a>
      </header>

      {alerts}
      {error && (
        <div role="alert" className="mb-3">
          <p>Could not load: {error.message}</p>
          <button
            type="button"
            className="min-h-11 font-semibold text-primary"
            onClick={() => {
              void setup.refetch()
              void people.refetch()
            }}
          >
            Try again
          </button>
        </div>
      )}
      {setup.data && people.data ? (
        <Home client={client} setup={setup.data} people={people.data} />
      ) : (
        !error && (
          <p role="status" className="text-muted">
            {offline ? 'No connection. Your figures will load when you are back online.' : 'Loading…'}
          </p>
        )
      )}

      <div className="fixed inset-x-0 bottom-0 bg-ground pt-2 pb-[max(env(safe-area-inset-bottom),1rem)]">
        <div className="mx-auto max-w-md px-screen">
          <a
            href="#/add"
            onClick={() => setRetry(undefined)}
            className="flex min-h-14 w-full items-center justify-center rounded-full bg-primary font-semibold text-surface active:bg-deep"
          >
            Add entry
          </a>
        </div>
      </div>
    </main>
  )
}
