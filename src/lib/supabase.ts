import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types.ts'
import { storageKey } from './session.ts'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY (see .env.example)')
}

export const supabase = createClient<Database>(url, anonKey, { auth: { storageKey } })
