// Two steps: email a six-digit code, then type it here. No link to tap, so the
// session is created in the app that asked for it (matters for installed PWAs).
import { type FormEvent, useEffect, useState } from 'react'
import type { LedgerClient } from './lib/ledger/index.ts'
import {
  codeTimeLeft,
  forgetPendingSignIn,
  loadPendingSignIn,
  NO_ACCOUNT,
  requestCode,
  verifyCode,
} from './lib/signIn.ts'

const EXPIRED = 'That code has expired. Ask for a new one.'

export function SignIn({ client, notice = '' }: { client: LedgerClient; notice?: string }) {
  // Read once, on the first render, so a restart comes back to the same step.
  const [restored] = useState(() => {
    const pending = loadPendingSignIn()
    return { pending, live: pending !== null && codeTimeLeft(pending) > 0 }
  })
  const [email, setEmail] = useState(restored.pending?.email ?? '')
  const [expiresAt, setExpiresAt] = useState(restored.live ? restored.pending!.expiresAt : null)
  const [code, setCode] = useState('')
  const [status, setStatus] = useState(
    notice || (restored.pending && !restored.live ? EXPIRED : ''),
  )
  const [busy, setBusy] = useState(false)
  // The address the server did not know, while we offer to create it.
  const [unknown, setUnknown] = useState('')

  useEffect(() => {
    if (expiresAt === null) return
    const timer = setTimeout(
      () => {
        setExpiresAt(null)
        setCode('')
        setStatus(EXPIRED)
      },
      codeTimeLeft({ email, expiresAt }),
    )
    return () => clearTimeout(timer)
  }, [email, expiresAt])

  async function send(create: boolean) {
    setBusy(true)
    const result = await requestCode(client, email, { create })
    setUnknown(result.status === 'no_account' ? email : '')
    if (result.status === 'sent') {
      setExpiresAt(result.pending.expiresAt)
      setStatus(`We emailed a six-digit code to ${email}.`)
    } else {
      setStatus(result.status === 'no_account' ? NO_ACCOUNT : result.message)
    }
    setBusy(false)
  }

  function sendCode(event: FormEvent) {
    event.preventDefault()
    void send(false)
  }

  async function verify(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    const error = await verifyCode(client, email, code)
    if (error) setStatus(error)
    setBusy(false)
  }

  function startOver() {
    forgetPendingSignIn()
    setExpiresAt(null)
    setCode('')
    setStatus('')
    setUnknown('')
  }

  return (
    <div className="space-y-3">
      <h1 className="font-display text-2xl font-semibold">Cashbook</h1>
      {expiresAt === null ? (
        <form onSubmit={sendCode} className="space-y-3">
          <label className="block">
            Email
            <input
              className="mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-3"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <button
            className="min-h-12 w-full rounded-full bg-primary font-semibold text-surface active:bg-deep disabled:bg-tint disabled:text-muted"
            disabled={busy}
          >
            Email me a code
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <p>
            Code sent to {email}. It works until{' '}
            {new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          </p>
          <label className="block">
            Six-digit code
            <input
              className="mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-3"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button
            className="min-h-12 w-full rounded-full bg-primary font-semibold text-surface active:bg-deep disabled:bg-tint disabled:text-muted"
            disabled={busy}
          >
            Sign in
          </button>
          <button type="button" className="min-h-11 w-full text-primary underline" onClick={startOver}>
            Use another email or resend
          </button>
        </form>
      )}
      <p role="status">{status}</p>
      {/* Withdrawn as soon as the address is edited. */}
      {expiresAt === null && unknown !== '' && unknown === email && (
        <button
          type="button"
          className="min-h-12 w-full rounded-control border border-line bg-surface px-4 font-medium"
          disabled={busy}
          onClick={() => void send(true)}
        >
          Create an account for {unknown}
        </button>
      )}
    </div>
  )
}
