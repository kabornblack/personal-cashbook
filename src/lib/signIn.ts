/**
 * The two-step sign-in, kept apart from the screen so it survives a reload: an
 * installed phone app may be reloaded while its user is reading their mail.
 */
import type { LedgerClient } from './ledger/index.ts'

/** Must equal the server's OTP expiry (otp_expiry in supabase/config.toml). */
export const OTP_TTL_SECONDS = 600

export const ACCOUNT_GONE = 'This account no longer exists. It has been deleted.'

const PENDING_KEY = 'cashbook.pendingSignIn'
// In localStorage, because it has to outlast the app being closed.
const DELETION_KEY = 'cashbook.deletionStarted'

type Store = 'sessionStorage' | 'localStorage'

// Storage can be missing or throw (blocked, private mode). Sign-in must still
// work then; it just will not be remembered.
function read(store: Store, key: string): string | null {
  try {
    return globalThis[store].getItem(key)
  } catch {
    return null
  }
}
function write(store: Store, key: string, value: string | null) {
  try {
    if (value === null) globalThis[store].removeItem(key)
    else globalThis[store].setItem(key, value)
  } catch {
    // Not remembered.
  }
}

export interface PendingSignIn {
  email: string
  /** When the emailed code stops working, in ms since the epoch. */
  expiresAt: number
}

/** What was in progress before a reload, whether or not the code is still good. */
export function loadPendingSignIn(): PendingSignIn | null {
  try {
    const value = JSON.parse(read('sessionStorage', PENDING_KEY) ?? 'null') as PendingSignIn | null
    return typeof value?.email === 'string' && typeof value.expiresAt === 'number' ? value : null
  } catch {
    return null
  }
}

export const forgetPendingSignIn = () => write('sessionStorage', PENDING_KEY, null)

/** Milliseconds the code has left; 0 if expired or the stored time makes no sense. */
export function codeTimeLeft(pending: PendingSignIn, now = Date.now()): number {
  const left = pending.expiresAt - now
  // More than a full lifetime left means the clock moved: do not trust it.
  return left > 0 && left <= OTP_TTL_SECONDS * 1000 ? left : 0
}

export const noteDeletionStarted = (email: string) =>
  write('localStorage', DELETION_KEY, email.toLowerCase())
export const clearDeletionStarted = () => write('localStorage', DELETION_KEY, null)

export type CodeRequest =
  | { status: 'sent'; pending: PendingSignIn }
  | { status: 'account_gone' }
  | { status: 'error'; message: string }

export async function requestCode(client: LedgerClient, email: string): Promise<CodeRequest> {
  // Normally an unknown address gets a new account. After a deletion started on
  // this device, ask first, so a deleted account is not silently replaced.
  const deleting = read('localStorage', DELETION_KEY) === email.trim().toLowerCase()
  // Counted from before the request, so a code is never thought to live longer.
  const expiresAt = Date.now() + OTP_TTL_SECONDS * 1000
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: !deleting },
  })
  // "Signups not allowed for otp": there is no account with this address.
  if (deleting && error?.code === 'otp_disabled') {
    clearDeletionStarted()
    forgetPendingSignIn()
    return { status: 'account_gone' }
  }
  if (error) return { status: 'error', message: error.message }

  if (deleting) clearDeletionStarted()
  const pending = { email, expiresAt }
  write('sessionStorage', PENDING_KEY, JSON.stringify(pending))
  return { status: 'sent', pending }
}

/** Resolves to an error message, or null once signed in. */
export async function verifyCode(
  client: LedgerClient,
  email: string,
  code: string,
): Promise<string | null> {
  const { error } = await client.auth.verifyOtp({ email, token: code.trim(), type: 'email' })
  if (error) return error.message
  forgetPendingSignIn()
  return null
}

/**
 * For app start: a stored session can outlive its account. Signs out and returns
 * true only when the server says the account is gone, never on other failures.
 */
export async function dropDeletedAccount(client: LedgerClient): Promise<boolean> {
  const { data } = await client.auth.getSession()
  if (!data.session) return false
  const { error } = await client.auth.getUser()
  if (error?.code !== 'user_not_found') return false
  clearDeletionStarted()
  await client.auth.signOut({ scope: 'local' })
  return true
}
