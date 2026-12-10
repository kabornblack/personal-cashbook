// The part of the app that paints first: the Add screen, from what this device
// already holds. Signing in, reading from the server and sending to it load after
// it has been painted, beside it, so the screen never restarts under a finger.
// Keep this file's imports free of supabase-js and TanStack Query:
// scripts/check-budget.ts fails the build if either gets in.
//
// Screens are chosen by the address's hash, so links are real links and the
// Android back button works, without a router dependency.
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { outbox, readCache } from './lib/device.ts'
import { describeDraft, type Draft, isNewPerson } from './lib/entry.ts'
import { createInbox, type Inbox } from './lib/inbox.ts'
import { formatMoney } from './lib/ledger/index.ts'
import type { Person, Setup } from './lib/reports.ts'
import { AddEntry } from './screens/AddEntry.tsx'
import { AddButton } from './ui/parts.tsx'

/** What the Add screen shows, once the rest of the app can say. */
export interface AddData {
  userId: string
  setup?: Setup
  people?: Person[]
  /** Why the books and people could not be read, if they could not. */
  unavailable?: string
  /** Earlier entries still on their way to the server. */
  unsent: number
  alerts: ReactNode
}

/** What the rest of the app is given by the front. */
export interface Desk {
  userId: string | undefined
  /** The address's hash. */
  route: string
  /** Present whenever userId is. */
  inbox: Inbox | undefined
  setUser(userId: string | undefined): void
  publish(data: AddData): void
  /** Opens a refused entry to be saved afresh; with nothing, forgets one. */
  retry(draft: Draft | undefined): void
}

export type Rest = ComponentType<{ desk: Desk }>

const subscribe = (changed: () => void) => {
  window.addEventListener('hashchange', changed)
  return () => window.removeEventListener('hashchange', changed)
}

const isAdd = (route: string) => route.startsWith('#/add') || route === '#/opening'

/** Runs `load` once the screen has been painted. */
function useAfterPaint(load: () => Promise<{ default: Rest }>) {
  const [loaded, setLoaded] = useState<{ Rest?: Rest; failed?: boolean }>({})
  useEffect(() => {
    let wanted = true
    let started = false
    const start = () => {
      if (started || !wanted) return
      started = true
      load().then(
        (module) => wanted && setLoaded({ Rest: module.default }),
        () => wanted && setLoaded({ failed: true }),
      )
    }
    const frame = requestAnimationFrame(() => setTimeout(start))
    // A page that is not on screen draws no frames, and may still have to send.
    const fallback = setTimeout(start, 1000)
    return () => {
      wanted = false
      cancelAnimationFrame(frame)
      clearTimeout(fallback)
    }
  }, [load])
  return loaded
}

export function Front({
  initialUser,
  load,
}: {
  initialUser: string | undefined
  /** Must be the same function on every render. */
  load: () => Promise<{ default: Rest }>
}) {
  const [userId, setUser] = useState(initialUser)
  const route = useSyncExternalStore(subscribe, () => window.location.hash)
  const inbox = useMemo(() => (userId ? createInbox(userId) : undefined), [userId])
  const [published, publish] = useState<AddData>()
  const [again, setAgain] = useState<Draft>()
  const { Rest, failed } = useAfterPaint(load)

  const retry = useCallback((draft: Draft | undefined) => {
    setAgain(draft)
    if (draft) window.location.hash = draft.shape.startsWith('owed') ? '/opening' : '/add'
  }, [])
  const desk = useMemo<Desk>(
    () => ({ userId, route, inbox, setUser, publish, retry }),
    [userId, route, inbox, retry],
  )

  const adding = userId !== undefined && isAdd(route)

  // Two fixed places: the second filling in must not restart the first.
  return (
    <>
      {adding && (
        <AddPage
          key={userId}
          userId={userId}
          opening={route === '#/opening'}
          // "#/add/<person>": Add, opened for someone.
          presetPerson={/^#\/add\/([^/?]+)/.exec(route)?.[1]}
          inbox={inbox!}
          live={published?.userId === userId ? published : undefined}
          again={again}
          onSaved={() => setAgain(undefined)}
        />
      )}
      {Rest ? <Rest desk={desk} /> : !adding && <Starting userId={userId} failed={failed} />}
    </>
  )
}

function AddPage({
  userId,
  opening,
  presetPerson,
  inbox,
  live,
  again,
  onSaved,
}: {
  userId: string
  opening: boolean
  presetPerson: string | undefined
  inbox: Inbox
  live: AddData | undefined
  again: Draft | undefined
  onSaved: () => void
}) {
  const fromDevice = () => ({
    setup: readCache<Setup>(userId, 'setup'),
    people: readCache<Person[]>(userId, 'people'),
  })
  const [stored, setStored] = useState(fromDevice)
  const { setup, people } = live ?? stored

  return (
    <>
      {live?.alerts && <div className="mx-auto max-w-md px-screen pt-3">{live.alerts}</div>}
      <AddEntry
        // A fresh screen for each route and for each retry.
        key={`${opening}:${again ? 'retry' : 'new'}:${presetPerson ?? ''}`}
        presetPerson={presetPerson}
        setup={setup}
        people={people}
        opening={opening}
        initial={again}
        unavailable={live?.unavailable}
        unsent={live?.unsent}
        onAddPerson={(person) => {
          inbox.send(person)
          setStored(fromDevice())
        }}
        onSave={(draft) => {
          inbox.send(draft)
          if (!opening) {
            onSaved()
            // Replace, so "back" from Home does not reopen a saved entry.
            window.location.replace('#/')
          }
        }}
      />
    </>
  )
}

/** Shown until the rest has loaded, on any screen but Add. */
function Starting({ userId, failed }: { userId: string | undefined; failed?: boolean }) {
  const status = failed ? (
    <button
      type="button"
      className="min-h-11 font-semibold text-primary"
      onClick={() => window.location.reload()}
    >
      Could not start. Reload
    </button>
  ) : (
    <p role="status" className="text-muted">
      Loading…
    </p>
  )
  if (!userId) return <main className="p-screen">{status}</main>
  return (
    <main className="mx-auto max-w-md px-screen pt-[max(env(safe-area-inset-top),0.5rem)] pb-28">
      <h1 className="mb-3 flex min-h-11 items-center font-display text-2xl font-semibold">
        Cashbook
      </h1>
      {outbox(userId).map(
        (item) =>
          !isNewPerson(item) && (
            <p key={item.requestId} className="mb-3 text-sm">
              Kept on this device, not sent yet: {describeDraft(item)},{' '}
              {formatMoney(item.amountMinor, item.currency)}
            </p>
          ),
      )}
      {status}
      <AddButton />
    </main>
  )
}
