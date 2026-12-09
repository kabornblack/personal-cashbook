// Whose session is on this device, readable before supabase-js has loaded.
const url = import.meta.env.VITE_SUPABASE_URL

/** supabase-js's own default, written out so storedUserId can rely on it. */
export const storageKey = url ? `sb-${new URL(url).hostname.split('.')[0]}-auth-token` : ''

/**
 * Whose session is stored on this device, without asking the server. For showing
 * their cached figures at once; it grants nothing, since every request is still
 * checked by the database.
 */
export function storedUserId(): string | undefined {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as {
      user?: { id?: string }
    } | null
    return stored?.user?.id
  } catch {
    return undefined
  }
}
