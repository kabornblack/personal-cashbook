// Optimistic saving: the figures change at once and are put back if the write
// fails. Lives above the screens, so it outlasts the Add screen closing.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { applyToPeople, applyToYear, type Draft, record, yearOf } from './lib/entry.ts'
import type { LedgerClient } from './lib/ledger/index.ts'
import type { Person, YearSummary } from './lib/reports.ts'

export const peopleKey = ['people'] as const
export const yearKey = (bookId: string, year: number) => ['year', bookId, year] as const
const mutationKey = ['record-entry'] as const

export function useRecordEntry(
  client: LedgerClient,
  onFailed: (draft: Draft, error: Error) => void,
) {
  const cache = useQueryClient()

  function apply(draft: Draft, sign: 1n | -1n) {
    cache.setQueryData<Person[]>(peopleKey, (people) => people && applyToPeople(people, draft, sign))
    const year = yearOf(draft.date, draft.book.fiscalYearStartMonth)
    cache.setQueryData<YearSummary[]>(
      yearKey(draft.book.id, year),
      (rows) => rows && applyToYear(rows, draft, sign),
    )
  }

  return useMutation({
    mutationKey,
    // Fail at once when offline. A paused write would be lost if the app closed.
    networkMode: 'always',
    mutationFn: (draft: Draft) => record(client, draft),
    onMutate: async (draft) => {
      // A refetch already on its way must not overwrite the new figures.
      await cache.cancelQueries({ queryKey: peopleKey })
      await cache.cancelQueries({ queryKey: ['year'] })
      const before = cache
        .getQueryData<Person[]>(peopleKey)
        ?.find((p) => p.counterpartyId === draft.person?.id)
      apply(draft, 1n)
      return { before }
    },
    onError: (error, draft, context) => {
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
      onFailed(draft, error)
    },
    onSettled: () => {
      // Ask the server only once nothing else is on its way, or its answer would
      // briefly undo an entry still being saved.
      if (cache.isMutating({ mutationKey }) === 1) {
        void cache.invalidateQueries({ queryKey: peopleKey })
        void cache.invalidateQueries({ queryKey: ['year'] })
      }
    },
  })
}
