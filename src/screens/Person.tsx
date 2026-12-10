// A person's page: where things stand in words, two actions, and the statement.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { fetchStatement } from '../lib/history.ts'
import { type LedgerClient, updatePerson } from '../lib/ledger/index.ts'
import { cleanPhone } from '../lib/phone.ts'
import type { Person as PersonRecord } from '../lib/reports.ts'
import {
  position,
  reminderText,
  smsLink,
  whatsappLink,
  withRunningBalance,
} from '../lib/statement.ts'
import { EntryRows } from '../ui/EntryRows.tsx'
import { OpenItems, useOpenItems } from './Items.tsx'
import { useReadBetweenSaves } from '../useRecordEntry.ts'

export const statementKey = (id: string) => ['statement', id] as const

export function PersonPage({
  client,
  person,
}: {
  client: LedgerClient
  person: PersonRecord | undefined
}) {
  const between = useReadBetweenSaves()
  const [editing, setEditing] = useState(false)
  const items = useOpenItems(client)
  const statement = useQuery({
    queryKey: statementKey(person?.counterpartyId ?? ''),
    queryFn: () => fetchStatement(client, person!.counterpartyId),
    enabled: (query) => person !== undefined && between(query),
  })

  if (!person) {
    return (
      <Page title="Not found">
        <p className="text-muted">This person is not in your list.</p>
      </Page>
    )
  }

  const lines = position(person.name, person.balances)
  const owedToYou = person.balances.find((b) => b.balanceMinor > 0n)
  const rows = statement.data ? withRunningBalance(statement.data.rows) : undefined
  const from = `#/person/${person.counterpartyId}`
  const text = owedToYou
    ? reminderText(person.name, owedToYou.balanceMinor, owedToYou.currency)
    : undefined

  return (
    <Page
      title={person.name}
      right={
        <button
          type="button"
          className="min-h-11 font-medium text-primary"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? 'Close' : 'Edit'}
        </button>
      }
    >
      {editing && (
        <PersonForm
          client={client}
          person={person}
          phone={statement.data?.phone ?? ''}
          onDone={() => setEditing(false)}
        />
      )}
      <section
        aria-label="Where things stand"
        className="rounded-card border border-line bg-surface p-5"
      >
        {lines.map((line, i) => (
          <p
            key={line}
            data-testid="position"
            className={`font-display text-2xl font-semibold ${
              i > 0 ? 'mt-1' : ''
            } ${
              line === 'Settled' ? 'text-muted' : line.includes(' owes you ') ? 'text-positive' : 'text-negative'
            }`}
          >
            {line}
          </p>
        ))}
        <div className="mt-4 flex flex-wrap gap-2">
          <a
            href={`#/add/${person.counterpartyId}`}
            className="flex min-h-11 flex-1 items-center justify-center rounded-full bg-primary px-4 font-semibold text-surface active:bg-deep"
          >
            Record a payment
          </a>
          {text ? (
            <details className="flex-1">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-center rounded-full border border-primary px-4 font-semibold text-primary">
                Send a reminder
              </summary>
              <div className="mt-2 flex gap-2">
                <a
                  href={whatsappLink(statement.data?.phone ?? null, text)}
                  className="flex min-h-11 flex-1 items-center justify-center rounded-control border border-line bg-ground font-medium"
                >
                  WhatsApp
                </a>
                <a
                  href={smsLink(statement.data?.phone ?? null, text)}
                  className="flex min-h-11 flex-1 items-center justify-center rounded-control border border-line bg-ground font-medium"
                >
                  Text message
                </a>
              </div>
            </details>
          ) : (
            <span className="flex min-h-11 flex-1 items-center justify-center rounded-full border border-line px-4 text-muted">
              No reminder needed
            </span>
          )}
        </div>
      </section>

      <section aria-label="Statement" className="mt-5">
        <h2 className="font-display text-xl font-semibold">Statement</h2>
        {!rows ? (
          <p role="status" className="mt-2 text-muted">
            {statement.error ? 'Could not load the statement.' : 'Loading…'}
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-2 text-muted">Nothing recorded with {person.name} yet.</p>
        ) : (
          <EntryRows rows={rows} among={rows} from={from} running />
        )}
      </section>

      <section aria-label="Items lent" className="mt-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold">Items lent</h2>
          <a
            href={`#/item/new/${person.counterpartyId}`}
            className="inline-flex min-h-11 items-center font-medium text-primary"
          >
            Lend an item
          </a>
        </div>
        {(() => {
          const mine = items.data?.filter((i) => i.personId === person.counterpartyId)
          if (!mine) return null
          return mine.length === 0 ? (
            <p className="mt-1 text-muted">No items out with {person.name}.</p>
          ) : (
            <OpenItems client={client} items={mine} />
          )
        })()}
      </section>
    </Page>
  )
}

/** Name and phone number: both can be changed, and the number can be left out. */
function PersonForm({
  client,
  person,
  phone,
  onDone,
}: {
  client: LedgerClient
  person: PersonRecord
  phone: string
  onDone: () => void
}) {
  const cache = useQueryClient()
  const [name, setName] = useState(person.name)
  const [typed, setTyped] = useState(phone)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function save(event: FormEvent) {
    event.preventDefault()
    const clean = cleanPhone(typed)
    if (name.trim() === '') return setError('A person needs a name')
    if (!clean.ok) return setError(clean.reason)
    setBusy(true)
    setError(undefined)
    try {
      await updatePerson(client, { id: person.counterpartyId, name, phone: clean.phone })
      await cache.invalidateQueries()
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
      setBusy(false)
    }
  }

  const field = 'mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-4 text-base text-ink'
  return (
    <form onSubmit={save} aria-label="Edit person" className="mb-4 rounded-card border border-line bg-surface p-4">
      <label className="block text-sm text-muted">
        Name
        <input className={field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </label>
      <label className="mt-2 block text-sm text-muted">
        Phone (optional)
        <input
          className={field}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder="+372 5555 1234"
        />
      </label>
      <p className="mt-1 text-xs text-muted">
        With the country code. It is used only to open a reminder in WhatsApp or a text message.
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm text-negative">
          {error}
        </p>
      )}
      <button
        disabled={busy}
        className="mt-3 min-h-12 w-full rounded-control bg-primary font-semibold text-surface active:bg-deep disabled:opacity-60"
      >
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  )
}

/** The frame the new pages share: a back link and a title. */
export function Page({
  title,
  back = '#/',
  children,
  right,
}: {
  title: string
  back?: string
  children: React.ReactNode
  right?: React.ReactNode
}) {
  return (
    <main className="mx-auto max-w-md px-screen pt-[max(env(safe-area-inset-top),0.5rem)] pb-12">
      <header className="mb-3 flex items-center gap-2">
        <a href={back} className="flex min-h-11 min-w-11 items-center font-medium text-primary">
          Back
        </a>
        <h1 className="min-w-0 flex-1 truncate text-center font-display text-xl font-semibold">
          {title}
        </h1>
        <span className="flex min-w-11 justify-end">{right}</span>
      </header>
      {children}
    </main>
  )
}

