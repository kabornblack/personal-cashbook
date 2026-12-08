// Smoke UI only: proves auth, RLS and the views work end to end.
import type { Session } from '@supabase/supabase-js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useEffect, useState } from 'react'
import { formatMoney } from './lib/ledger/index.ts'
import {
  type Book,
  fetchBooks,
  fetchPeople,
  fetchYearSummaries,
  fiscalYearOf,
} from './lib/reports.ts'
import { supabase } from './lib/supabase.ts'

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const queryClient = useQueryClient()

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      // Never show one user's cached figures to the next.
      if (event === 'SIGNED_OUT') queryClient.clear()
      setSession(next)
    })
    return () => data.subscription.unsubscribe()
  }, [queryClient])

  if (session === undefined) return <main className="p-4">Loading…</main>
  return <main className="mx-auto max-w-md p-4">{session ? <Overview /> : <SignIn />}</main>
}

// Two steps: email a six-digit code, then type it here. No link to tap, so the
// session is created in the app that asked for it (matters for installed PWAs).
function SignIn() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function sendCode(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    const { error } = await supabase.auth.signInWithOtp({ email })
    setStatus(error ? error.message : `We emailed a six-digit code to ${email}.`)
    if (!error) setCodeSent(true)
    setBusy(false)
  }

  async function verify(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    const { error } = await supabase.auth.verifyOtp({ email, token: code.trim(), type: 'email' })
    if (error) setStatus(error.message)
    setBusy(false)
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Cashbook</h1>
      {!codeSent ? (
        <form onSubmit={sendCode} className="space-y-3">
          <label className="block">
            Email
            <input
              className="block w-full border p-2"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <button className="border px-4 py-2" disabled={busy}>
            Email me a code
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <label className="block">
            Six-digit code
            <input
              className="block w-full border p-2"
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
          <button className="border px-4 py-2" disabled={busy}>
            Sign in
          </button>
          <button
            type="button"
            className="ml-3 underline"
            onClick={() => {
              setCodeSent(false)
              setCode('')
              setStatus('')
            }}
          >
            Use another email or resend
          </button>
        </form>
      )}
      <p role="status">{status}</p>
    </div>
  )
}

function Overview() {
  const books = useQuery({ queryKey: ['books'], queryFn: () => fetchBooks(supabase) })
  const people = useQuery({ queryKey: ['people'], queryFn: () => fetchPeople(supabase) })

  const error = books.error ?? people.error

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Cashbook</h1>
        <button className="border px-3 py-1" onClick={() => void supabase.auth.signOut()}>
          Sign out
        </button>
      </header>

      {error && <p role="alert">Could not load: {error.message}</p>}
      {(books.isPending || people.isPending) && <p>Loading…</p>}
      {books.data?.length === 0 && <p>No books yet.</p>}

      {books.data && people.data && (
        <>
          <section>
            <h2 className="font-bold">People</h2>
            {people.data.length === 0 && <p>No people yet.</p>}
            <ul>
              {people.data.map((p) => (
                <li key={p.counterpartyId}>
                  {p.balances.length === 0 && `${p.name}: nothing recorded`}
                  {p.balances
                    .map((b) =>
                      b.balanceMinor > 0n
                        ? `${p.name} owes you ${formatMoney(b.balanceMinor, b.currency)}`
                        : b.balanceMinor < 0n
                          ? `You owe ${p.name} ${formatMoney(-b.balanceMinor, b.currency)}`
                          : `${p.name}: settled (${b.currency})`,
                    )
                    .join('; ')}
                  <span className="text-gray-500">
                    {' '}
                    · {books.data.find((book) => book.id === p.bookId)?.name}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {books.data.map((book) => (
            <BookYear key={book.id} book={book} />
          ))}
        </>
      )}
    </div>
  )
}

function BookYear({ book }: { book: Book }) {
  const year = fiscalYearOf(new Date(), book.fiscalYearStartMonth)
  const summary = useQuery({
    queryKey: ['year-summary', book.id, year],
    queryFn: () => fetchYearSummaries(supabase, book.id, year),
  })

  const rows = summary.data?.length
    ? summary.data
    : [{ currency: book.baseCurrency, incomeMinor: 0n, expenseMinor: 0n, netMinor: 0n }]

  return (
    <section>
      <h2 className="font-bold">
        {book.name}: {year}
      </h2>
      {summary.error && <p role="alert">Could not load: {summary.error.message}</p>}
      {summary.isPending && <p>Loading…</p>}
      {summary.data &&
        rows.map((row) => (
          <dl key={row.currency} className="grid grid-cols-2">
            <dt>In</dt>
            <dd className="text-right">{formatMoney(row.incomeMinor, row.currency)}</dd>
            <dt>Out</dt>
            <dd className="text-right">{formatMoney(row.expenseMinor, row.currency)}</dd>
            <dt>Net</dt>
            <dd className="text-right">{formatMoney(row.netMinor, row.currency)}</dd>
          </dl>
        ))}
    </section>
  )
}
