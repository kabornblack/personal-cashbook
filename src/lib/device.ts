/**
 * What is kept on this device, per user:
 *  - the cache: what the app last read, so it can open and save without waiting.
 *    Only a copy; the server's answer replaces it. Cleared on sign-out.
 *  - the outbox: entries saved here whose fate is not yet known. Each keeps its
 *    request id, so sending it again cannot record it twice. Kept across
 *    sign-out, because it may be the only copy.
 * Storage may be full or unavailable; neither is allowed to stop the app.
 */
import type { Draft } from './entry.ts'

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

/** Every user's, so no one's figures stay on a device they signed out of. */
export const clearCache = () => remove(CACHE)

/** For a deleted account: unsent entries go too, as there is nowhere to send them. */
export const forgetDevice = () => remove(CACHE, OUTBOX)

export const outbox = (userId: string): Draft[] => read<Draft[]>(OUTBOX + userId) ?? []

export function keepInOutbox(userId: string, draft: Draft) {
  write(OUTBOX + userId, [...outbox(userId).filter((d) => d.requestId !== draft.requestId), draft])
}

export function dropFromOutbox(userId: string, requestId: string) {
  write(
    OUTBOX + userId,
    outbox(userId).filter((d) => d.requestId !== requestId),
  )
}
