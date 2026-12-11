import { useQuery } from '@tanstack/react-query'
import { fetchRecentEntries, recentKey } from '../lib/history.ts'
import { dayLabel, isoDate } from '../lib/dates.ts'
import { balanceIn, yearOf } from '../lib/entry.ts'
import { formatMoney, type LedgerClient } from '../lib/ledger/index.ts'
import { readCache, writeCache } from '../lib/device.ts'
import {
  type Activity,
  fetchYearSummaries,
  type Person,
  recentFirst,
  type Setup,
  type YearSummary,
} from '../lib/reports.ts'
import { EntryRows } from '../ui/EntryRows.tsx'
import { Figure } from '../ui/Figure.tsx'
import { useOpenItems } from './Items.tsx'
import { Avatar } from '../ui/parts.tsx'
import { useReadBetweenSaves, yearKey } from '../useRecordEntry.ts'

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
    }
  })
}

export function Home({
  client,
  userId,
  setup,
  people,
}: {
  client: LedgerClient
  userId: string
  setup: Setup
  people: Person[]
}) {
  const personal = setup.books.find((b) => b.kind === 'personal')
  const [first, ...others] = totals(people, personal?.baseCurrency ?? 'EUR')
  const settled = (p: Person) => p.balances.every((b) => b.balanceMinor === 0n)
  const listed = [...people].sort(
    (a, b) => Number(settled(a)) - Number(settled(b)) || recentFirst(a, b),
  )
  const open = people.filter((p) => !settled(p)).length
  const items = useOpenItems(client)
  const between = useReadBetweenSaves()
  const recent = useQuery({
    queryKey: recentKey,
    queryFn: () => fetchRecentEntries(client),
    enabled: (query) => between(query),
  })
  const out = items.data?.length ?? 0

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
        <div className="mt-3 border-t border-line pt-3">
          <h2 className="text-sm text-muted">You owe</h2>
          <p data-testid="you-owe">
            <Figure
              minor={first!.youOwe}
              currency={first!.currency}
              className="text-2xl font-medium text-negative"
            />
          </p>
        </div>
        {others.map((t) => (
          <p key={t.currency} className="mt-2 text-sm text-muted">
            Also owed to you {formatMoney(t.owedToYou, t.currency)}, you owe{' '}
            {formatMoney(t.youOwe, t.currency)}
          </p>
        ))}
        {/* Counts both directions, so it sits under both figures. */}
        <p className="mt-2 text-sm text-muted" data-testid="open-people">
          {open === 0
            ? 'No one has an open balance'
            : `${open} ${open === 1 ? 'person has' : 'people have'} an open balance, either way`}
        </p>
      </section>

      <BusinessYear client={client} userId={userId} setup={setup} />

      {out > 0 && (
        <a
          href="#/items"
          data-testid="items-out"
          className="mt-3 flex min-h-12 items-center justify-between rounded-card border border-line bg-surface px-5"
        >
          <span>
            {out === 1 ? '1 item' : `${out} items`} lent out
          </span>
          <span aria-hidden="true" className="text-primary">
            ›
          </span>
        </a>
      )}

      {recent.data && recent.data.length > 0 && (
        <section aria-label="Recent" className="mt-5">
          <h2 className="font-display text-xl font-semibold">Recent</h2>
          <EntryRows rows={recent.data} among={recent.data} from="#/" />
        </section>
      )}

      <section aria-label="People" className="mt-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold">People</h2>
          <div className="flex gap-4">
            <a href="#/item/new" className="inline-flex min-h-11 items-center font-medium text-primary">
              Lend an item
            </a>
            <a href="#/opening" className="inline-flex min-h-11 items-center font-medium text-primary">
              Add earlier debt
            </a>
          </div>
        </div>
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
              <PersonRow key={person.counterpartyId} person={person} />
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function PersonRow({ person }: { person: Person }) {
  const rows = person.balances.filter((b) => b.balanceMinor !== 0n)
  const quiet = rows.length === 0
  return (
    <li data-testid={`person-${person.name}`}>
      <a
        href={`#/person/${person.counterpartyId}`}
        className="flex min-h-16 items-center gap-3 py-2 active:bg-tint"
      >
      <Avatar name={person.name} quiet={quiet} />
      <div className="min-w-0 flex-1">
        <p className={`truncate font-medium ${quiet ? 'text-muted' : ''}`}>{person.name}</p>
        <p className="truncate text-sm text-muted">
          {person.lastActivity ? activityLine(person.lastActivity) : 'Nothing recorded yet'}
        </p>
      </div>
      <div className="text-right">
        {/* A person with nothing owed says so once: "settled", or nothing at all
            when the line under their name already says nothing is recorded. */}
        {quiet && person.lastActivity && <p className="text-sm text-muted">settled</p>}
        {rows.map(({ currency, balanceMinor }) => {
          const [tone, words] =
            balanceMinor > 0n
              ? ['text-positive', 'owes you']
              : ['text-negative', 'you owe']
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
      {/* It opens their statement; the arrow says so. */}
      <span aria-hidden="true" className="text-xl text-muted">
        ›
      </span>
      </a>
    </li>
  )
}

function BusinessYear({
  client,
  userId,
  setup,
}: {
  client: LedgerClient
  userId: string
  setup: Setup
}) {
  const book = setup.books.find((b) => b.kind === 'fie')
  const year = yearOf(isoDate(), book?.fiscalYearStartMonth ?? 1)
  const saved = `year.${book?.id}.${year}`
  const between = useReadBetweenSaves()
  const summary = useQuery({
    queryKey: yearKey(book?.id ?? '', year),
    queryFn: async () => {
      const rows = await fetchYearSummaries(client, book!.id, year)
      writeCache(userId, saved, rows)
      return rows
    },
    enabled: (query) => book !== undefined && between(query),
    initialData: () => readCache<YearSummary[]>(userId, saved),
    // Old as far as the query is concerned, so it is fetched again at once.
    initialDataUpdatedAt: 0,
  })
  if (!book) return null

  const none = { currency: book.baseCurrency, incomeMinor: 0n, expenseMinor: 0n, netMinor: 0n }

  return (
    <section aria-label="Business year" className="mt-3 rounded-card bg-tint p-5">
      <a
        href={`#/year/${year}`}
        className="flex min-h-11 items-center justify-between font-display text-lg font-semibold text-deep"
        aria-label={`Open the year ${year}: closing figures, export and lock`}
      >
        <h2>Business {year}</h2>
        <span aria-hidden="true">Year ›</span>
      </a>
      <a href="#/business" className="block" aria-label="Open the business book">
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
                // Plain clay is too faint to read on the tint.
                className={`text-2xl font-semibold ${
                  row.netMinor < 0n ? 'text-negativeOnTint' : 'text-deep'
                }`}
              />
            </p>
          </div>
        ))
      )}
      </a>
    </section>
  )
}
