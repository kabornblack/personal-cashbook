// The signed-in app. Screens are chosen by the address's hash, so links are real
// links and the Android back button works, without a router dependency.
import { useMutationState, useQuery } from '@tanstack/react-query'
import { useCallback, useState, useSyncExternalStore } from 'react'
import { readCache, writeCache } from './lib/device.ts'
import { describeDraft, type Draft } from './lib/entry.ts'
import { formatMoney, type LedgerClient, LedgerError, REQUEST_MISMATCH } from './lib/ledger/index.ts'
import { fetchPeople, fetchSetup, type Person, type Setup } from './lib/reports.ts'
import { AddEntry } from './screens/AddEntry.tsx'
import { Home } from './screens/Home.tsx'
import { Settings } from './screens/Settings.tsx'
import { SettingsIcon } from './ui/parts.tsx'
import { mutationKey, peopleKey, useReadBetweenSaves, useRecordEntry } from './useRecordEntry.ts'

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
  /** Sending it again cannot help, so it is not offered. */
  final: boolean
}

const what = (draft: Draft) =>
  `${describeDraft(draft)}, ${formatMoney(draft.amountMinor, draft.currency)}`

/** A query that starts from what this device last read, and refreshes at once. */
function useCached<T>(userId: string, key: readonly string[], name: string, fetch: () => Promise<T>) {
  const enabled = useReadBetweenSaves()
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async () => {
      const data = await fetch()
      writeCache(userId, name, data)
      return data
    },
    initialData: () => readCache<T>(userId, name),
    initialDataUpdatedAt: 0,
  })
}

export function Shell({ client, userId }: { client: LedgerClient; userId: string }) {
  const route = useSyncExternalStore(subscribe, () => window.location.hash)
  const setup = useCached<Setup>(userId, ['setup'], 'setup', () => fetchSetup(client))
  const people = useCached<Person[]>(userId, peopleKey, 'people', () => fetchPeople(client))
  const [failures, setFailures] = useState<Failure[]>([])
  const [retry, setRetry] = useState<Draft>()

  // Only refusals arrive here: a lost answer is retried until there is one.
  const failed = useCallback((draft: Draft, error: Error) => {
    const final = error instanceof LedgerError && error.code === REQUEST_MISMATCH
    const message = final
      ? `Not saved: ${what(draft)}. Something else was already recorded for this save, so the app will not send it again.`
      : `Not saved: ${what(draft)}. ${error.message}`
    setFailures((list) => [...list, { draft, message, final }])
  }, [])
  const entry = useRecordEntry(client, userId, failed)

  const sending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (m) => ({ draft: m.state.variables as Draft, tries: m.state.failureCount }),
  })
  // A save in its first attempt needs no mention. Once one is held up, every one
  // queued behind it is too.
  const held = sending.some((x) => x.tries > 0 || entry.isResumed(x.draft.requestId))
  const waiting = held ? sending : []

  const drop = (failure: Failure) => setFailures((list) => list.filter((f) => f !== failure))
  // Home lists them; the Add screen only counts them, to keep Save in view.
  const notices = waiting.map(({ draft }) => (
    <div
      key={draft.requestId}
      role="status"
      className="mb-3 rounded-card border border-line bg-surface p-4 text-sm"
    >
      Not sent yet: {what(draft)}. It is kept on this device and sent again until it gets through.
    </div>
  ))
  const alerts = failures.map((failure) => (
    <div
      key={failure.draft.requestId}
      role="alert"
      className="mb-3 rounded-card border border-negative bg-surface p-4"
    >
      <p className="text-sm">{failure.message}</p>
      <div className="mt-1 flex gap-4">
        {!failure.final && (
          <button
            type="button"
            className="min-h-11 font-semibold text-primary"
            // Nothing was written, so this opens it to be saved afresh.
            onClick={() => {
              drop(failure)
              setRetry(failure.draft)
              window.location.hash = failure.draft.shape.startsWith('owed') ? '/opening' : '/add'
            }}
          >
            Try again
          </button>
        )}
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
          unsent={waiting.length}
          onSave={(draft) => {
            entry.save(draft)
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

      {notices}
      {alerts}
      {offline && setup.data && people.data && (
        <p role="status" className="mb-3 text-sm text-muted">
          No connection. These are the figures last loaded on this device.
        </p>
      )}
      {error && !offline && (
        <div role="alert" className="mb-3">
          <p>
            {setup.data && people.data ? 'Could not refresh' : 'Could not load'}: {error.message}
          </p>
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
        <Home client={client} userId={userId} setup={setup.data} people={people.data} />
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
