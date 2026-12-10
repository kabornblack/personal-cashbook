// A person's page: where things stand in words, two actions, and the statement.
import { useQuery } from '@tanstack/react-query'
import { fetchStatement } from '../lib/history.ts'
import type { LedgerClient } from '../lib/ledger/index.ts'
import type { Person as PersonRecord } from '../lib/reports.ts'
import {
  position,
  reminderText,
  smsLink,
  whatsappLink,
  withRunningBalance,
} from '../lib/statement.ts'
import { EntryRows } from '../ui/EntryRows.tsx'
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
    <Page title={person.name}>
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
    </Page>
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

