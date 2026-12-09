import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types.ts'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY (see .env.example)')
}

// supabase-js's own default, written out so storedUserId can rely on it.
const storageKey = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`

export const supabase = createClient<Database>(url, anonKey, { auth: { storageKey } })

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
