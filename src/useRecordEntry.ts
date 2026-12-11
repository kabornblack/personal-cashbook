// Optimistic saving: the figures change at once. A write whose answer is lost is
// sent again, with the same id, until the database answers; only a refusal puts
// the figures back. Lives above the screens, so it outlasts the Add screen
// closing, and what is unsent is kept on the device, so it outlasts the app
// closing too. New people and entries share one queue.
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import {
  cachePerson,
  dropFromOutbox,
  keepInOutbox,
  outbox,
  uncachePerson,
  writeCache,
} from './lib/device.ts'
import {
  applyToPeople,
  applyToYear,
  type Draft,
  isNewPerson,
  newcomer,
  personOfDraft,
  type Queued,
  yearOf,
} from './lib/entry.ts'
import type { Inbox } from './lib/inbox.ts'
import { record } from './lib/record.ts'
import { addPerson, isTransient, type LedgerClient } from './lib/ledger/index.ts'
import type { Person, YearSummary } from './lib/reports.ts'

export const peopleKey = ['people'] as const
export const yearKey = (bookId: string, year: number) => ['year', bookId, year] as const
export const mutationKey = ['record-entry'] as const

/** Sooner at first, then every ten seconds, so a returned connection is soon used. */
const retryDelay = (attempt: number) => Math.min(1000 * 2 ** attempt, 10_000)

/**
 * For the `enabled` option of a query whose figures a save changes. While one is
 * on its way the server's answer may not include it, and would undo on screen
 * what was just entered, so nothing is read again until it settles. A first read,
 * with nothing to show yet, still goes ahead.
 */
export function useReadBetweenSaves() {
  // Read during render, so a screen opened by Save already knows.
  const saving = useIsMutating({ mutationKey }) > 0
  return (query: { state: { data: unknown } }) =>
    !saving || query.state.data === undefined
}

export function useRecordEntry(
  client: LedgerClient,
  userId: string,
  inbox: Inbox,
  onFailed: (item: Queued, error: Error) => void,
) {
  const cache = useQueryClient()
  // Signed out: stop trying, and leave what is unsent for the next sign-in.
  const alive = useRef(true)
  // Items left over from an earlier run. Entries among them are not applied to
  // the figures: the server may already have them.
  const resumed = useRef(new Set<string>())
  const resumedOnce = useRef(false)

  function unlist(id: string) {
    uncachePerson(userId, id)
    cache.setQueryData<Person[]>(peopleKey, (people) =>
      people?.filter((p) => p.counterpartyId !== id),
    )
  }

  function apply(draft: Draft, sign: 1n | -1n) {
    cache.setQueryData<Person[]>(peopleKey, (people) => people && applyToPeople(people, draft, sign))
    const year = yearOf(draft.date, draft.book.fiscalYearStartMonth)
    cache.setQueryData<YearSummary[]>(
      yearKey(draft.book.id, year),
      (rows) => rows && applyToYear(rows, draft, sign),
    )
  }

  const mutation = useMutation({
    mutationKey,
    // Offline attempts fail and are retried, rather than waiting on the library's
    // idea of being online, which is wrong for an app opened without a connection.
    networkMode: 'always',
    // One at a time, in the order saved: a person must arrive before the loan to
    // them, and a loan before its repayment, or the database would refuse.
    scope: { id: 'ledger' },
    retry: (_, error) => alive.current && isTransient(error),
    retryDelay,
    mutationFn: (item: Queued) => {
      // The wait before an attempt may have outlasted the sign-in.
      if (!alive.current) return Promise.reject(new Error('Stopped'))
      return isNewPerson(item)
        ? addPerson(client, {
            id: item.requestId,
            bookId: item.bookId,
            name: item.name,
            phone: item.phone,
          })
        : record(client, item)
    },
    onMutate: async (item): Promise<{ before?: Person }> => {
      keepInOutbox(userId, item)
      if (isNewPerson(item)) {
        // Listed at once, even when left over: listing someone twice is nothing.
        const person = newcomer(item)
        cachePerson(userId, person)
        await cache.cancelQueries({ queryKey: peopleKey })
        cache.setQueryData<Person[]>(peopleKey, (people) =>
          !people || people.some((p) => p.counterpartyId === item.requestId)
            ? people
            : [...people, person],
        )
        return {}
      }
      const draft = item
      // A debt that brings its person: listed at once, and taken off again if the
      // database refuses, since it has then added no one.
      if (draft.createsPerson) {
        const person = personOfDraft(draft)
        cachePerson(userId, person)
        await cache.cancelQueries({ queryKey: peopleKey })
        cache.setQueryData<Person[]>(peopleKey, (people) =>
          !people || people.some((p) => p.counterpartyId === person.counterpartyId)
            ? people
            : [...people, person],
        )
      }
      if (resumed.current.has(draft.requestId)) return {}
      // A refetch already on its way must not overwrite the new figures.
      await cache.cancelQueries({ queryKey: peopleKey })
      await cache.cancelQueries({ queryKey: ['year'] })
      const before = cache
        .getQueryData<Person[]>(peopleKey)
        ?.find((p) => p.counterpartyId === draft.person?.id)
      apply(draft, 1n)
      return { before }
    },
    onSuccess: (_, item) => {
      dropFromOutbox(userId, item.requestId)
      // So that closing the app now does not reopen it on the old figures.
      const people = cache.getQueryData<Person[]>(peopleKey)
      if (alive.current && people && cache.isMutating({ mutationKey }) === 1) {
        writeCache(userId, 'people', people)
      }
    },
    onError: (error, item, context) => {
      if (!alive.current) return
      dropFromOutbox(userId, item.requestId)
      if (isNewPerson(item)) {
        unlist(item.requestId)
        return onFailed(item, error)
      }
      const draft = item
      if (draft.createsPerson) unlist(draft.person!.id)
      else if (!resumed.current.has(draft.requestId)) {
        apply(draft, -1n)
        const before = context?.before
        if (before) {
          cache.setQueryData<Person[]>(peopleKey, (people) =>
            people?.map((p) =>
              p.counterpartyId === before.counterpartyId
                ? { ...p, lastActivity: before.lastActivity }
                : p,
            ),
          )
        }
      }
      onFailed(draft, error)
    },
    onSettled: () => {
      // Ask the server only once nothing else is on its way, or its answer would
      // briefly undo an entry still being saved.
      if (alive.current && cache.isMutating({ mutationKey }) === 1) {
        void cache.invalidateQueries({ queryKey: peopleKey })
        void cache.invalidateQueries({ queryKey: ['year'] })
        // The statement and the business list change with every entry too.
        void cache.invalidateQueries({ queryKey: ['statement'] })
        void cache.invalidateQueries({ queryKey: ['business'] })
        void cache.invalidateQueries({ queryKey: ['recent'] })
      }
    },
  })

  const { mutate } = mutation
  const save = useCallback((item: Queued) => mutate(item), [mutate])

  useEffect(() => {
    alive.current = true
    if (!resumedOnce.current) {
      resumedOnce.current = true
      for (const item of outbox(userId)) {
        // What the inbox still holds was saved just now, and follows below.
        if (inbox.holds(item.requestId)) continue
        resumed.current.add(item.requestId)
        save(item)
      }
    }
    const disconnect = inbox.connect(save)
    return () => {
      disconnect()
      alive.current = false
    }
  }, [userId, inbox, save])

  return { isResumed: (requestId: string) => resumed.current.has(requestId) }
}
