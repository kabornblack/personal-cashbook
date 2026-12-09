/**
 * What is kept on this device, per user:
 *  - the cache: what the app last read, so it can open and save without waiting.
 *    Only a copy; the server's answer replaces it. Cleared on sign-out.
 *  - the outbox: people and entries saved here whose fate is not yet known, in
 *    the order saved. Each keeps its id, so sending it again cannot record it
 *    twice. Kept across sign-out, because it may be the only copy.
 * Storage may be full or unavailable; neither is allowed to stop the app.
 */
import type { Queued } from './entry.ts'
import type { Person } from './reports.ts'

const CACHE = 'cashbook.cache.v1.'
const OUTBOX = 'cashbook.outbox.v1.'

const encode = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? { $int: v.toString() } : v))

const decode = (text: string): unknown =>
  JSON.parse(text, (_, v: unknown) =>
    v !== null && typeof v === 'object' && '$int' in v ? BigInt(v.$int as string) : v,
  )

function read<T>(key: string): T | undefined {
  try {
    const text = localStorage.getItem(key)
    return text === null ? undefined : (decode(text) as T)
  } catch {
    return undefined
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, encode(value))
  } catch {
    // Without storage the app works as it did before there was any.
  }
}

export const readCache = <T>(userId: string, name: string) => read<T>(`${CACHE}${userId}.${name}`)

export const writeCache = (userId: string, name: string, value: unknown) =>
  write(`${CACHE}${userId}.${name}`, value)

function remove(...prefixes: string[]) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (prefixes.some((p) => key.startsWith(p))) localStorage.removeItem(key)
    }
  } catch {
    // Nothing was stored either.
  }
}

/**
 * Lists someone in the cached people, so they are still there if the app is
 * closed before they have been sent.
 */
export function cachePerson(userId: string, person: Person) {
  const people = readCache<Person[]>(userId, 'people')
  if (people && !people.some((p) => p.counterpartyId === person.counterpartyId)) {
    writeCache(userId, 'people', [...people, person])
  }
}

export function uncachePerson(userId: string, id: string) {
  const people = readCache<Person[]>(userId, 'people')
  if (people) {
    writeCache(
      userId,
      'people',
      people.filter((p) => p.counterpartyId !== id),
    )
  }
}

/** Every user's, so no one's figures stay on a device they signed out of. */
export const clearCache = () => remove(CACHE)

/** For a deleted account: unsent entries go too, as there is nowhere to send them. */
export const forgetDevice = () => remove(CACHE, OUTBOX)

export const outbox = (userId: string): Queued[] => read<Queued[]>(OUTBOX + userId) ?? []

export function keepInOutbox(userId: string, item: Queued) {
  write(OUTBOX + userId, [...outbox(userId).filter((d) => d.requestId !== item.requestId), item])
}

/** For entries not yet sent that name a person who turned out to have another id. */
export function renameInOutbox(userId: string, from: string, to: string) {
  write(
    OUTBOX + userId,
    outbox(userId).map((item) =>
      'person' in item && item.person?.id === from
        ? { ...item, person: { ...item.person, id: to } }
        : item,
    ),
  )
}

export function dropFromOutbox(userId: string, requestId: string) {
  write(
    OUTBOX + userId,
    outbox(userId).filter((d) => d.requestId !== requestId),
  )
}
