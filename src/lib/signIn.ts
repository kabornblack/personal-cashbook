/**
 * The two-step sign-in, kept apart from the screen so it survives a restart: an
 * installed phone app may be closed while its user is reading their mail.
 */
import { forgetDevice } from './device.ts'
import type { LedgerClient } from './ledger/index.ts'

/** Must equal the server's OTP expiry (otp_expiry in supabase/config.toml). */
export const OTP_TTL_SECONDS = 600

export const ACCOUNT_GONE = 'This account no longer exists. It has been deleted.'
export const NO_ACCOUNT = 'No account for that address'

const PENDING_KEY = 'cashbook.pendingSignIn'

// localStorage, because iOS can close an installed app completely while its user
// reads their mail. It can be missing or throw (blocked, private mode); sign-in
// must still work then, it just will not be remembered.
function read(): string | null {
  try {
    return globalThis.localStorage.getItem(PENDING_KEY)
  } catch {
    return null
  }
}
function write(value: string | null) {
  try {
    if (value === null) globalThis.localStorage.removeItem(PENDING_KEY)
    else globalThis.localStorage.setItem(PENDING_KEY, value)
  } catch {
    // Not remembered.
  }
}

export interface PendingSignIn {
  email: string
  /** When the emailed code stops working, in ms since the epoch. */
  expiresAt: number
}

/** What was in progress before the app closed, whether or not the code is still good. */
export function loadPendingSignIn(): PendingSignIn | null {
  try {
    const value = JSON.parse(read() ?? 'null') as PendingSignIn | null
    return typeof value?.email === 'string' && typeof value.expiresAt === 'number' ? value : null
  } catch {
    return null
  }
}

export const forgetPendingSignIn = () => write(null)

/** Milliseconds the code has left; 0 if expired or the stored time makes no sense. */
export function codeTimeLeft(pending: PendingSignIn, now = Date.now()): number {
  const left = pending.expiresAt - now
  // More than a full lifetime left means the clock moved: do not trust it.
  return left > 0 && left <= OTP_TTL_SECONDS * 1000 ? left : 0
}

export type CodeRequest =
  | { status: 'sent'; pending: PendingSignIn }
  | { status: 'no_account' }
  | { status: 'error'; message: string }

/**
 * Emails a code to an existing account. An unknown address (a typo, a deleted
 * account) creates nothing unless `create` is set, which must only follow the
 * user deliberately asking for a new account.
 */
export async function requestCode(
  client: LedgerClient,
  email: string,
  { create = false }: { create?: boolean } = {},
): Promise<CodeRequest> {
  // Counted from before the request, so a code is never thought to live longer.
  const expiresAt = Date.now() + OTP_TTL_SECONDS * 1000
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: create },
  })
  // "Signups not allowed for otp": there is no account with this address.
  if (!create && error?.code === 'otp_disabled') {
    forgetPendingSignIn()
    return { status: 'no_account' }
  }
  if (error) return { status: 'error', message: error.message }

  const pending = { email, expiresAt }
  write(JSON.stringify(pending))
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
  forgetDevice()
  await client.auth.signOut({ scope: 'local' })
  return true
}
