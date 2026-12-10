// Things lent out that are not money. They never touch a balance or an export.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { dayLabel, isoDate } from '../lib/dates.ts'
import {
  addLentItem,
  checkItem,
  closeItem,
  fetchOpenItems,
  itemsKey,
  type LentItem,
} from '../lib/items.ts'
import { addPerson, type LedgerClient } from '../lib/ledger/index.ts'
import { cleanPhone } from '../lib/phone.ts'
import type { Person } from '../lib/reports.ts'
import { Page } from './Person.tsx'

export const useOpenItems = (client: LedgerClient) =>
  useQuery({ queryKey: itemsKey, queryFn: () => fetchOpenItems(client) })

/** Open items, each with "Returned" and "Lost". */
export function OpenItems({
  client,
  items,
  names,
}: {
  client: LedgerClient
  items: LentItem[]
  /** When given, each line says who has it. */
  names?: Map<string, string>
}) {
  const cache = useQueryClient()
  const [asking, setAsking] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const today = isoDate()

  async function close(id: string, outcome: 'returned' | 'lost') {
    setBusy(true)
    setError(undefined)
    try {
      await closeItem(client, id, outcome, today)
      setAsking(undefined)
      await cache.invalidateQueries({ queryKey: itemsKey })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  const action = 'min-h-11 flex-1 rounded-control border border-line bg-ground px-3 text-sm font-medium'
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((item) => {
          const late = item.dueOn !== null && item.dueOn < today
          return (
            <li key={item.id} data-testid={`item-${item.name}`} className="py-3">
              <p className="font-medium">{item.name}</p>
              <p className="text-sm text-muted">
                {names ? `${names.get(item.personId) ?? 'Someone'} · ` : ''}
                Lent {dayLabel(item.lentOn)}
                {item.dueOn && (
                  <>
                    {' · '}
                    <span className={late ? 'font-medium text-negative' : undefined}>
                      {late ? 'Was due back ' : 'Due back '}
                      {dayLabel(item.dueOn)}
                    </span>
                  </>
                )}
              </p>
              {item.note && <p className="text-sm text-muted">{item.note}</p>}
              {asking === item.id ? (
                <div role="group" aria-label={`Lost: ${item.name}`} className="mt-2">
                  <p className="text-sm">Mark “{item.name}” as lost? It will stop showing as out.</p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={action} disabled={busy} onClick={() => setAsking(undefined)}>
                      Keep it out
                    </button>
                    <button
                      type="button"
                      className={`${action} border-negative text-negative`}
                      disabled={busy}
                      onClick={() => close(item.id, 'lost')}
                    >
                      Yes, it is lost
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className={action}
                    disabled={busy}
                    aria-label={`Returned: ${item.name}`}
                    onClick={() => close(item.id, 'returned')}
                  >
                    Returned
                  </button>
                  <button
                    type="button"
                    className={action}
                    disabled={busy}
                    aria-label={`Lost: ${item.name}`}
                    onClick={() => setAsking(item.id)}
                  >
                    Lost
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-sm text-negative">
          {error}
        </p>
      )}
    </>
  )
}

/** Every open item, with who has it. */
export function ItemsPage({ client, people }: { client: LedgerClient; people: Person[] }) {
  const items = useOpenItems(client)
  const names = new Map(people.map((p) => [p.counterpartyId, p.name]))
  return (
    <Page
      title="Items lent out"
      right={
        <a href="#/item/new" className="flex min-h-11 items-center font-medium text-primary">
          Lend
        </a>
      }
    >
      <p className="mb-3 text-sm text-muted">
        Things you have lent that are not money. They are not part of any balance or export.
      </p>
      {!items.data ? (
        <p role="status" className="text-muted">
          {items.error ? 'Could not load the items.' : 'Loading…'}
        </p>
      ) : items.data.length === 0 ? (
        <p className="text-muted">Nothing is out. When you lend a drill, a book or a camera, it shows here.</p>
      ) : (
        <OpenItems client={client} items={items.data} names={names} />
      )}
    </Page>
  )
}

const NEW = '__new__'

/** Lend an item: what, to whom, when, optionally when it is due back. */
export function LendItem({
  client,
  people,
  presetPerson,
}: {
  client: LedgerClient
  people: Person[]
  presetPerson?: string
}) {
  const cache = useQueryClient()
  const preset = people.find((p) => p.counterpartyId === presetPerson)
  const [who, setWho] = useState(preset?.counterpartyId ?? (people.length === 0 ? NEW : ''))
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [name, setName] = useState('')
  const [lentOn, setLentOn] = useState(isoDate())
  const [dueOn, setDueOn] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const back = preset ? `#/person/${preset.counterpartyId}` : '#/items'

  async function save(event: FormEvent) {
    event.preventDefault()
    const phone = cleanPhone(newPhone)
    const problem =
      who === ''
        ? 'Choose who has it'
        : who === NEW && newName.trim() === ''
          ? 'Type their name'
          : who === NEW && !phone.ok
            ? phone.reason
            : checkItem({ name, lentOn, dueOn })
    if (problem) return setError(problem)
    setBusy(true)
    setError(undefined)
    try {
      let personId = who
      // Items belong to the personal book, with the people lent to.
      let bookId = people.find((p) => p.counterpartyId === who)?.bookId
      if (who === NEW) {
        bookId = personalBookId(people, cache.getQueryData(['setup']))
        if (!bookId) throw new Error('Your books have not loaded yet.')
        personId = crypto.randomUUID()
        await addPerson(client, {
          id: personId,
          bookId,
          name: newName,
          phone: phone.ok ? (phone.phone ?? undefined) : undefined,
        })
        await cache.invalidateQueries({ queryKey: ['people'] })
      }
      await addLentItem(client, { bookId: bookId!, personId, name, lentOn, dueOn, note })
      await cache.invalidateQueries({ queryKey: itemsKey })
      window.location.hash = who === NEW ? '#/items' : back
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
      setBusy(false)
    }
  }

  const field =
    'mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-4 text-base text-ink'
  return (
    <Page title="Lend an item" back={back}>
      <form onSubmit={save} aria-label="Lend an item" noValidate>
        <label className="block text-sm text-muted">
          What is it?
          <input
            className={field}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Drill, book, camera"
            autoComplete="off"
            autoCapitalize="sentences"
            autoFocus
          />
        </label>
        <label className="mt-3 block text-sm text-muted">
          Who has it?
          <select className={field} value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="" disabled>
              Choose a person
            </option>
            {people.map((p) => (
              <option key={p.counterpartyId} value={p.counterpartyId}>
                {p.name}
              </option>
            ))}
            <option value={NEW}>Someone new…</option>
          </select>
        </label>
        {who === NEW && (
          <div className="mt-2 rounded-card border border-line bg-surface p-3">
            <label className="block text-sm text-muted">
              Their name
              <input className={field} value={newName} onChange={(e) => setNewName(e.target.value)} autoComplete="off" />
            </label>
            <label className="mt-2 block text-sm text-muted">
              Phone (optional)
              <input
                className={field}
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                type="tel"
                inputMode="tel"
                placeholder="+372 5555 1234"
              />
            </label>
          </div>
        )}
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block text-sm text-muted">
            Lent on
            <input type="date" className={field} value={lentOn} onChange={(e) => setLentOn(e.target.value)} />
          </label>
          <label className="block text-sm text-muted">
            Due back (optional)
            <input type="date" className={field} value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
          </label>
        </div>
        <label className="mt-3 block text-sm text-muted">
          Note (optional)
          <input className={field} value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
        </label>
        {error && (
          <p role="alert" className="mt-2 text-sm text-negative">
            {error}
          </p>
        )}
        <button
          disabled={busy}
          className="mt-4 min-h-14 w-full rounded-full bg-primary font-semibold text-surface active:bg-deep disabled:opacity-60"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
        <p className="mt-2 text-sm text-muted">Needs a connection. No money is recorded.</p>
      </form>
    </Page>
  )
}

function personalBookId(people: Person[], setup: unknown): string | undefined {
  const books = (setup as { books?: Array<{ id: string; kind: string }> } | undefined)?.books
  return books?.find((b) => b.kind === 'personal')?.id ?? people[0]?.bookId
}
