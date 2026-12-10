// The signed-in app behind the first paint: reads the books and people, sends
// what was saved, and shows every screen but Add, which Front.tsx holds.
import { useMutationState, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Desk } from './Front.tsx'
import { LOAD_FAILED, OFFLINE_FIRST } from './lib/copy.ts'
import { readCache, writeCache } from './lib/device.ts'
import { describeDraft, isNewPerson, type Queued } from './lib/entry.ts'
import { formatMoney, type LedgerClient, LedgerError, REQUEST_MISMATCH } from './lib/ledger/index.ts'
import { fetchPeople, fetchSetup, type Person, type Setup } from './lib/reports.ts'
import { BusinessBook } from './screens/BusinessBook.tsx'
import { EditEntry } from './screens/EditEntry.tsx'
import { EntryPage } from './screens/EntryPage.tsx'
import { ItemsPage, LendItem } from './screens/Items.tsx'
import { Home } from './screens/Home.tsx'
import { PersonPage } from './screens/Person.tsx'
import { YearPage } from './screens/Year.tsx'
import { Settings } from './screens/Settings.tsx'
import { AddButton, SettingsIcon } from './ui/parts.tsx'
import { mutationKey, peopleKey, useReadBetweenSaves, useRecordEntry } from './useRecordEntry.ts'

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

type Page =
  | { name: 'person'; id: string }
  | { name: 'entry'; id: string }
  | { name: 'edit'; id: string }
  | { name: 'business'; year: number | undefined }
  | { name: 'year'; year: number | undefined }
  | { name: 'items' }
  | { name: 'lend'; person?: string }

/** The pages that list or correct entries, from the address's hash. */
function pageFor(route: string): Page | undefined {
  const path = route.split('?')[0]!
  const id = /^#\/(person|entry|edit)\/([^/]+)$/.exec(path)
  if (id) return { name: id[1] as 'person' | 'entry' | 'edit', id: decodeURIComponent(id[2]!) } as Page
  if (path === '#/items') return { name: 'items' }
  const lend = /^#\/item\/new(?:\/([^/]+))?$/.exec(path)
  if (lend) return { name: 'lend', person: lend[1] ? decodeURIComponent(lend[1]) : undefined }
  const business = /^#\/(business|year)(?:\/(\d{4}))?$/.exec(path)
  if (business) {
    return {
      name: business[1] as 'business' | 'year',
      year: business[2] ? Number(business[2]) : undefined,
    } as Page
  }
  return undefined
}

interface Failure {
  item: Queued
  message: string
  /** Sending it again cannot help, so it is not offered. */
  final: boolean
}

const what = (item: Queued) =>
  isNewPerson(item)
    ? `new person ${item.name}`
    : `${describeDraft(item)}, ${formatMoney(item.amountMinor, item.currency)}`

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

export function Shell({ client, desk }: { client: LedgerClient; desk: Desk }) {
  const { route, publish, retry } = desk
  const userId = desk.userId!
  const setup = useCached<Setup>(userId, ['setup'], 'setup', () => fetchSetup(client))
  const people = useCached<Person[]>(userId, peopleKey, 'people', () => fetchPeople(client))
  const [failures, setFailures] = useState<Failure[]>([])

  // Only refusals arrive here: a lost answer is retried until there is one.
  const failed = useCallback((item: Queued, error: Error) => {
    const final = error instanceof LedgerError && error.code === REQUEST_MISMATCH
    const message = final
      ? `Not saved: ${what(item)}. Something else was already recorded for this save, so the app will not send it again.`
      : `Not saved: ${what(item)}. ${error.message}`
    setFailures((list) => [...list, { item, message, final }])
  }, [])
  const queue = useRecordEntry(client, userId, desk.inbox!, failed)

  const sending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (m) => ({ item: m.state.variables as Queued, tries: m.state.failureCount }),
  })
  // A save in its first attempt needs no mention. Once one is held up, every one
  // queued behind it is too.
  const held = sending.some((x) => x.tries > 0 || queue.isResumed(x.item.requestId))
  // A new person needs no line of their own beside an entry that names them.
  const named = new Set(sending.map(({ item }) => (isNewPerson(item) ? '' : item.person?.id)))
  const waiting = held
    ? sending.map((x) => x.item).filter((i) => !isNewPerson(i) || !named.has(i.requestId))
    : []

  // Home lists them; the Add screen only counts them, to keep Save in view.
  const notices = waiting.map((item) => (
    <div
      key={item.requestId}
      role="status"
      className="mb-3 rounded-card border border-line bg-surface p-4 text-sm"
    >
      Not sent yet: {what(item)}. It is kept on this device and sent again until it gets through.
    </div>
  ))
  const alerts = failures.map((failure) => {
    const { item } = failure
    const drop = () => setFailures((list) => list.filter((f) => f !== failure))
    return (
      <div
        key={item.requestId}
        role="alert"
        className="mb-3 rounded-card border border-negative bg-surface p-4"
      >
        <p className="text-sm">{failure.message}</p>
        <div className="mt-1 flex gap-4">
          {!failure.final && !isNewPerson(item) && (
            <button
              type="button"
              className="min-h-11 font-semibold text-primary"
              // Nothing was written, so this opens it to be saved afresh.
              onClick={() => {
                drop()
                retry(item)
              }}
            >
              Try again
            </button>
          )}
          <button type="button" className="min-h-11 text-muted" onClick={drop}>
            Dismiss
          </button>
        </div>
      </div>
    )
  })

  // Without a connection a query waits or retries for a long while, which must
  // not read as "Loading…".
  const online = useSyncExternalStore(connection, () => navigator.onLine)
  const offline = !online || setup.fetchStatus === 'paused' || people.fetchStatus === 'paused'
  const error = setup.error ?? people.error
  const unavailable = offline ? OFFLINE_FIRST : error ? LOAD_FAILED : undefined

  const unsent = waiting.length
  useEffect(() => {
    publish({
      userId,
      setup: setup.data,
      people: people.data,
      unavailable,
      unsent,
      alerts: alerts.length > 0 ? alerts : null,
    })
    // `alerts` is built afresh every time; `failures` is what changes it.
  }, [publish, userId, setup.data, people.data, unavailable, unsent, failures])

  if (route === '#/settings') return <Settings client={client} />

  // Front shows the Add screen.
  if (route.startsWith('#/add') || route === '#/opening') return null

  // Pages that read the books once they have loaded.
  const page = pageFor(route)
  if (page) {
    if (!setup.data || !people.data) {
      return (
        <p role="status" className="p-screen text-muted">
          {error ? 'Could not load.' : 'Loading…'}
        </p>
      )
    }
    if (page.name === 'items') return <ItemsPage client={client} people={people.data} />
    if (page.name === 'lend') {
      return <LendItem client={client} people={people.data} presetPerson={page.person} />
    }
    if (page.name === 'person') {
      return (
        <PersonPage
          client={client}
          person={people.data.find((p) => p.counterpartyId === page.id)}
        />
      )
    }
    if (page.name === 'business') {
      return <BusinessBook client={client} setup={setup.data} year={page.year} />
    }
    if (page.name === 'year') {
      return <YearPage client={client} setup={setup.data} year={page.year} />
    }
    if (page.name === 'entry') {
      return <EntryPage client={client} setup={setup.data} id={page.id} route={route} />
    }
    return (
      <EditEntry client={client} setup={setup.data} people={people.data} id={page.id} route={route} />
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

      <AddButton onClick={() => retry(undefined)} />
    </main>
  )
}
