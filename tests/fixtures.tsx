// Shared by the tests that drive the pages: a user with people and entries, and
// the app mounted at an address.
import { randomUUID } from 'node:crypto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { isoDate } from '../src/lib/dates.ts'
import {
  addPerson,
  recordMoneyIn,
  recordMoneyOut,
  recordPayment,
} from '../src/lib/ledger/index.ts'
import { fetchSetup } from '../src/lib/reports.ts'
import { app } from './app.tsx'
import type { User } from './helpers.ts'

export const today = isoDate()
export const year = new Date().getFullYear()

export async function seed(user: User) {
  const setup = await fetchSetup(user.client)
  const personal = setup.books.find((b) => b.kind === 'personal')!
  const fie = setup.books.find((b) => b.kind === 'fie')!
  const person = async (name: string) => {
    const id = randomUUID()
    await addPerson(user.client, { id, bookId: personal.id, name })
    return id
  }
  const pay = (
    personId: string,
    direction: 'to_them' | 'from_them',
    minor: bigint,
    date = today,
  ) =>
    recordPayment(user.client, {
      bookId: personal.id,
      direction,
      amountMinor: minor,
      currency: 'EUR',
      date,
      counterpartyId: personId,
      accountId: setup.defaultAccounts[personal.id]!,
      requestId: randomUUID(),
    })
  const business = (kind: 'in' | 'out', minor: bigint, category: string, date = today) =>
    (kind === 'in' ? recordMoneyIn : recordMoneyOut)(user.client, {
      bookId: fie.id,
      amountMinor: minor,
      currency: 'EUR',
      date,
      description: category,
      categoryId: setup.categories.find((c) => c.bookId === fie.id && c.name === category)!.id,
      accountId: setup.defaultAccounts[fie.id]!,
      requestId: randomUUID(),
    })
  return { setup, personal, fie, person, pay, business }
}

export function mount(user: User, hash: string) {
  window.location.hash = hash
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queries}>{app(user.client, user.id)}</QueryClientProvider>)
  return userEvent.setup()
}

