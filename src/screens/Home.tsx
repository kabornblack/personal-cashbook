import { useQuery } from '@tanstack/react-query'
import { dayLabel, isoDate } from '../lib/dates.ts'
import { balanceIn, yearOf } from '../lib/entry.ts'
import { formatMoney, type LedgerClient } from '../lib/ledger/index.ts'
import { type Activity, fetchYearSummaries, type Person, type Setup } from '../lib/reports.ts'
import { Figure } from '../ui/Figure.tsx'
import { Avatar } from '../ui/parts.tsx'
import { yearKey } from '../useRecordEntry.ts'

const ACTIVITY: Record<Activity['kind'], string> = {
  lend: 'Lent',
  borrow: 'Borrowed',
  repayment_in: 'Paid you back',
  repayment_out: 'You paid back',
  money_in: 'Money in',
  money_out: 'Money out',
  transfer: 'Moved',
  // Earlier debts and write-offs: their own description says which.
  adjustment: '',
}

const activityLine = (a: Activity) =>
  `${ACTIVITY[a.kind] || a.description} ${formatMoney(a.amountMinor, a.currency)} · ${dayLabel(a.date)}`

/** What is owed each way, per currency, with the home currency first. */
function totals(people: Person[], home: string) {
  const currencies = new Set([home, ...people.flatMap((p) => p.balances.map((b) => b.currency))])
  return [...currencies].map((currency) => {
    const balances = people.map((p) => balanceIn(p, currency))
    return {
      currency,
      owedToYou: balances.reduce((sum, b) => (b > 0n ? sum + b : sum), 0n),
      youOwe: balances.reduce((sum, b) => (b < 0n ? sum - b : sum), 0n),
      youOweCount: balances.filter((b) => b < 0n).length,
    }
  })
}

export function Home({
  client,
  setup,
  people,
}: {
  client: LedgerClient
  setup: Setup
  people: Person[]
}) {
  const personal = setup.books.find((b) => b.kind === 'personal')
  const [first, ...others] = totals(people, personal?.baseCurrency ?? 'EUR')
  const settled = (p: Person) => p.balances.every((b) => b.balanceMinor === 0n)
  const listed = [...people].sort(
    (a, b) =>
      Number(settled(a)) - Number(settled(b)) ||
      (b.lastActivity?.date ?? '').localeCompare(a.lastActivity?.date ?? '') ||
      a.name.localeCompare(b.name),
  )
  const count = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

  return (
    <>
      <section aria-label="Debts" className="rounded-card border border-line bg-surface p-5">
        <h2 className="text-sm text-muted">Owed to you</h2>
        <p data-testid="owed-to-you">
          <Figure
            minor={first!.owedToYou}
            currency={first!.currency}
            className="text-4xl font-semibold text-positive"
          />
        </p>
        <div className="mt-3 flex items-end justify-between gap-3 border-t border-line pt-3">
          <div>
            <h2 className="text-sm text-muted">You owe</h2>
            <p data-testid="you-owe">
              <Figure
                minor={first!.youOwe}
                currency={first!.currency}
                className="text-2xl font-medium text-negative"
              />
            </p>
          </div>
          <p className="text-sm text-muted">to {count(first!.youOweCount)}</p>
        </div>
        {others.map((t) => (
          <p key={t.currency} className="mt-2 text-sm text-muted">
            Also owed to you {formatMoney(t.owedToYou, t.currency)}, you owe{' '}
            {formatMoney(t.youOwe, t.currency)}
          </p>
        ))}
      </section>

      <BusinessYear client={client} setup={setup} />

      <section aria-label="People" className="mt-5">
        <h2 className="font-display text-xl font-semibold">People</h2>
        {listed.length === 0 ? (
          <div className="mt-2">
            <p className="text-muted">
              No one here yet. Start with the debts you already have: who owes you, and whom you
              owe.
            </p>
            <a
              href="#/opening"
              className="mt-2 inline-flex min-h-11 items-center font-semibold text-primary underline"
            >
              Record an earlier debt
            </a>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {listed.map((person) => (
              <PersonRow
                key={person.counterpartyId}
                person={person}
                currency={setup.books.find((b) => b.id === person.bookId)?.baseCurrency ?? 'EUR'}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function PersonRow({ person, currency }: { person: Person; currency: string }) {
  const open = person.balances.filter((b) => b.balanceMinor !== 0n)
  const quiet = open.length === 0
  const rows = quiet ? [{ currency, balanceMinor: 0n }] : open
  return (
    <li className="flex min-h-16 items-center gap-3 py-2" data-testid={`person-${person.name}`}>
      <Avatar name={person.name} quiet={quiet} />
      <div className="min-w-0 flex-1">
        <p className={`truncate font-medium ${quiet ? 'text-muted' : ''}`}>{person.name}</p>
        <p className="truncate text-sm text-muted">
          {person.lastActivity ? activityLine(person.lastActivity) : 'Nothing recorded yet'}
        </p>
      </div>
      <div className="text-right">
        {rows.map(({ currency, balanceMinor }) => {
          const [tone, words] =
            balanceMinor > 0n
              ? ['text-positive', 'owes you']
              : balanceMinor < 0n
                ? ['text-negative', 'you owe']
                : ['text-muted', 'settled']
          return (
            <p key={currency}>
              <Figure
                minor={balanceMinor < 0n ? -balanceMinor : balanceMinor}
                currency={currency}
                className={`text-lg font-medium ${tone}`}
              />
              {/* The direction in words as well, not by colour alone. */}
              <span className="block text-xs text-muted">{words}</span>
            </p>
          )
        })}
      </div>
    </li>
  )
}

function BusinessYear({ client, setup }: { client: LedgerClient; setup: Setup }) {
  const book = setup.books.find((b) => b.kind === 'fie')
  const year = yearOf(isoDate(), book?.fiscalYearStartMonth ?? 1)
  const summary = useQuery({
    queryKey: yearKey(book?.id ?? '', year),
    queryFn: () => fetchYearSummaries(client, book!.id, year),
    enabled: book !== undefined,
  })
  if (!book) return null

  const none = { currency: book.baseCurrency, incomeMinor: 0n, expenseMinor: 0n, netMinor: 0n }

  return (
    <section aria-label="Business year" className="mt-3 rounded-card bg-tint p-5">
      <h2 className="font-display text-lg font-semibold text-deep">Business {year}</h2>
      {!summary.data ? (
        <p role="status" className="text-sm text-muted">
          {summary.error ? 'Could not load the year.' : 'Loading…'}
        </p>
      ) : (
        (summary.data.length ? summary.data : [none]).map((row) => (
          <div
            key={row.currency}
            data-testid="business"
            className="flex items-end justify-between gap-3"
          >
            <p className="text-sm text-muted">
              {/* A line may break at the dot, never inside a figure's phrase. */}
              <span className="whitespace-nowrap">
                In {formatMoney(row.incomeMinor, row.currency)}
              </span>{' '}
              ·{' '}
              <span className="whitespace-nowrap">
                Out {formatMoney(row.expenseMinor, row.currency)}
              </span>
            </p>
            <p className="text-right">
              <span className="block text-xs text-muted">Net</span>
              <Figure
                minor={row.netMinor}
                currency={row.currency}
                className="text-2xl font-semibold text-deep"
              />
            </p>
          </div>
        ))
      )}
    </section>
  )
}
