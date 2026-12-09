// Optimistic saving: the figures change at once. A write whose answer is lost is
// sent again, with the same request id, until the database answers; only a
// refusal puts the figures back. Lives above the screens, so it outlasts the Add
// screen closing, and unsent entries are kept on the device, so it outlasts the
// app closing too.
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import { dropFromOutbox, keepInOutbox, outbox, writeCache } from './lib/device.ts'
import { applyToPeople, applyToYear, type Draft, record, yearOf } from './lib/entry.ts'
import { isTransient, type LedgerClient } from './lib/ledger/index.ts'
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
  onFailed: (draft: Draft, error: Error) => void,
) {
  const cache = useQueryClient()
  // Signed out: stop trying, and leave what is unsent for the next sign-in.
  const alive = useRef(true)
  // Entries left over from an earlier run. They are not applied to the figures:
  // the server may already have them.
  const resumed = useRef(new Set<string>())
  const resumedOnce = useRef(false)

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
    // One at a time, in the order saved: a repayment must not overtake the loan
    // it repays, or the database would rightly refuse it.
    scope: { id: 'ledger' },
    retry: (_, error) => alive.current && isTransient(error),
    retryDelay,
    mutationFn: (draft: Draft) => record(client, draft),
    onMutate: async (draft) => {
      keepInOutbox(userId, draft)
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
    onSuccess: (_, draft) => {
      dropFromOutbox(userId, draft.requestId)
      // So that closing the app now does not reopen it on the old figures.
      const people = cache.getQueryData<Person[]>(peopleKey)
      if (alive.current && people && cache.isMutating({ mutationKey }) === 1) {
        writeCache(userId, 'people', people)
      }
    },
    onError: (error, draft, context) => {
      if (!alive.current) return
      dropFromOutbox(userId, draft.requestId)
      if (!resumed.current.has(draft.requestId)) {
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
      }
    },
  })

  const { mutate } = mutation
  const save = useCallback((draft: Draft) => mutate(draft), [mutate])

  useEffect(() => {
    alive.current = true
    if (!resumedOnce.current) {
      resumedOnce.current = true
      for (const draft of outbox(userId)) {
        resumed.current.add(draft.requestId)
        save(draft)
      }
    }
    return () => {
      alive.current = false
    }
  }, [userId, save])

  return { save, isResumed: (requestId: string) => resumed.current.has(requestId) }
}
