/**
 * What the Add screen records, in plain facts. This file holds the ONE mapping
 * from what the user chose to entry shape and book, picks the ledger function, and
 * works out what an entry will do to the figures on screen. It never builds
 * postings: the database does that.
 */
import {
  formatMoney,
  type LedgerClient,
  recordOpeningBalanceForNewPerson,
  recordPayment,
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordOpeningBalance,
  recordRepayment,
  type Replacement,
  isTransient,
  updatePerson,
} from './ledger/index.ts'
import type { EntryDetail } from './history.ts'
import {
  type Book,
  fiscalYearOf,
  type Person,
  type Setup,
  type YearSummary,
} from './reports.ts'

export type Shape = 'in' | 'out' | 'lent' | 'borrow' | 'repaid'
export type OpeningShape = 'owed_to_you' | 'owed_by_you'
export type AnyShape = Shape | OpeningShape

interface ShapeInfo {
  label: string
  /** The kind of book the entry lands in. Screens never name a book otherwise. */
  book: 'personal' | 'fie'
  /** What the second row asks for. */
  needs: 'person' | 'category'
}

export const SHAPES: Record<AnyShape, ShapeInfo> = {
  in: { label: 'In', book: 'fie', needs: 'category' },
  out: { label: 'Out', book: 'fie', needs: 'category' },
  lent: { label: 'Lent', book: 'personal', needs: 'person' },
  borrow: { label: 'Borrow', book: 'personal', needs: 'person' },
  repaid: { label: 'Repaid', book: 'personal', needs: 'person' },
  owed_to_you: { label: 'They owe me', book: 'personal', needs: 'person' },
  owed_by_you: { label: 'I owe them', book: 'personal', needs: 'person' },
}

export const OPENING_SHAPES: readonly OpeningShape[] = ['owed_to_you', 'owed_by_you']

// ---------------------------------------------------------------------------
// What the user chooses: who the money is with, then which way it went. The
// accounting kind (lent, borrow, repaid) is worked out here, never by the user.
// ---------------------------------------------------------------------------

export type Side = 'someone' | 'business'
export type Choice = 'paid_them' | 'paid_me' | 'got_paid' | 'spent'

export const SIDES: Record<Side, { label: string; choices: readonly Choice[] }> = {
  someone: { label: 'Someone', choices: ['paid_them', 'paid_me'] },
  business: { label: 'Business', choices: ['got_paid', 'spent'] },
}

export const CHOICES: Record<Choice, { label: string; side: Side }> = {
  paid_them: { label: 'I paid them', side: 'someone' },
  paid_me: { label: 'They paid me', side: 'someone' },
  got_paid: { label: 'I got paid', side: 'business' },
  spent: { label: 'I spent', side: 'business' },
}

/** The user's side decides the book; nothing else does. Earlier debts are personal. */
export const bookKindOf = (selection: Choice | OpeningShape): 'personal' | 'fie' =>
  selection in CHOICES && CHOICES[selection as Choice].side === 'business' ? 'fie' : 'personal'

/**
 * Each person has one account, so lending 50 and repaying 50 of a debt change the
 * balance the same way. Which one it is called follows from the balance:
 * paying someone you owe is a repayment, otherwise a loan; being paid by someone
 * who owes you is a repayment, otherwise a borrow.
 */
export function shapeFor(choice: Choice, balanceMinor: bigint): Shape {
  switch (choice) {
    case 'got_paid':
      return 'in'
    case 'spent':
      return 'out'
    case 'paid_them':
      return balanceMinor < 0n ? 'repaid' : 'lent'
    case 'paid_me':
      return balanceMinor > 0n ? 'repaid' : 'borrow'
  }
}

/** The choice that produced a draft, so a failed one can be shown again. */
export function choiceOf(draft: Pick<Draft, 'shape' | 'repayment'>): Choice {
  switch (draft.shape) {
    case 'in':
      return 'got_paid'
    case 'out':
      return 'spent'
    case 'lent':
      return 'paid_them'
    case 'borrow':
      return 'paid_me'
    default:
      return draft.repayment === 'out' ? 'paid_them' : 'paid_me'
  }
}

export function bookOfKind(books: Book[], kind: 'personal' | 'fie'): Book | undefined {
  return books.find((b) => b.kind === kind)
}

export function bookFor(books: Book[], shape: AnyShape): Book | undefined {
  return bookOfKind(books, SHAPES[shape].book)
}

/** An entry ready to record. */
export interface Draft {
  /** Minted when Save is tapped, and sent with every attempt of that tap. */
  requestId: string
  shape: AnyShape
  book: Book
  amountMinor: bigint
  currency: string
  /** 'YYYY-MM-DD' */
  date: string
  note: string
  /** Absent for earlier debts, where no money moves. */
  accountId?: string
  category?: { id: string; name: string }
  person?: { id: string; name: string }
  /** What the screen predicted, from the balance it had. Only 'in' and 'out' are final. */
  repayment?: 'in' | 'out'
  /**
   * Set for entries with a person: which way the money moved. The database decides
   * whether that is a loan, a borrowing or a repayment, so `shape` and `repayment`
   * above only drive what the screen shows until it reads the figures again.
   */
  payment?: 'to_them' | 'from_them'
  /** An earlier debt to a person not yet in the book: both arrive, or neither. */
  createsPerson?: boolean
  /** Their phone number, if one was given. Saved just after the debt arrives. */
  personPhone?: string
}

/**
 * Someone added here, waiting to be sent like any entry. The id is chosen on the
 * device, so that entries can name them before the database has heard of them.
 */
export interface NewPerson {
  kind: 'person'
  /** Their id. */
  requestId: string
  bookId: string
  name: string
  /** Optional, already in the form `cleanPhone` returns. */
  phone?: string
}

/** The person an entry creates, as they are listed until the server has them. */
export const personOfDraft = (draft: Draft): Person =>
  newcomer({
    kind: 'person',
    requestId: draft.person!.id,
    bookId: draft.book.id,
    name: draft.person!.name,
  })

/** What waits in the outbox. */
export type Queued = Draft | NewPerson

export const isNewPerson = (item: Queued): item is NewPerson => 'kind' in item

/** How someone just added is listed. */
export const newcomer = (added: NewPerson): Person => ({
  bookId: added.bookId,
  counterpartyId: added.requestId,
  name: added.name,
  archived: false,
  balances: [],
  lastActivity: null,
})

/** A repayment goes whichever way the debt does. Null when nothing is owed. */
export function repaymentDirection(balanceMinor: bigint): 'in' | 'out' | null {
  return balanceMinor > 0n ? 'in' : balanceMinor < 0n ? 'out' : null
}

/** How the entry changes what the person owes you. */
export function balanceChange(draft: Pick<Draft, 'shape' | 'amountMinor' | 'repayment'>): bigint {
  const { shape, amountMinor, repayment } = draft
  if (shape === 'lent' || shape === 'owed_to_you') return amountMinor
  if (shape === 'borrow' || shape === 'owed_by_you') return -amountMinor
  if (shape === 'repaid') return repayment === 'in' ? -amountMinor : amountMinor
  return 0n
}

/** "Tom owes you €500", from the balance the person will have afterwards. */
export function standing(name: string, balanceMinor: bigint, currency: string): string {
  if (balanceMinor > 0n) return `${name} owes you ${formatMoney(balanceMinor, currency)}`
  if (balanceMinor < 0n) return `you owe ${name} ${formatMoney(-balanceMinor, currency)}`
  return `you and ${name} are square`
}

/**
 * What saving will do, in plain words, for the line under the amount. It says
 * what happens, not where it is filed.
 */
export function effect(args: {
  shape: AnyShape
  name?: string
  /** What the person owes you now (negative: you owe them). */
  balanceMinor: bigint
  amountMinor: bigint
  repayment?: 'in' | 'out'
  currency: string
  /** The fiscal year of a business entry. */
  year: number
}): string {
  const { shape, name = '', balanceMinor, amountMinor, repayment, currency, year } = args
  if (shape === 'in') return `Recorded as business income for ${year}`
  if (shape === 'out') return `Recorded as a business expense for ${year}`
  if (amountMinor === 0n) return standing(name, balanceMinor, currency)
  const after = balanceMinor + balanceChange({ shape, amountMinor, repayment })
  const money = (m: bigint) => formatMoney(m < 0n ? -m : m, currency)
  if (shape === 'repaid') {
    const owedToYou = repayment === 'in'
    const debt = owedToYou ? `what ${name} owes you` : `what you owe ${name}`
    const remaining = owedToYou ? after : -after
    if (remaining > 0n) return `This pays off ${money(amountMinor)} of ${debt}, leaving ${money(remaining)}`
    if (remaining === 0n) return `This clears ${debt}`
    const reverse = owedToYou ? `you will owe ${name}` : `${name} will owe you`
    return `This clears ${debt}, and ${reverse} ${money(remaining)}`
  }
  if (after > 0n) return `${name} will owe you ${money(after)}`
  if (after < 0n) return `You will owe ${name} ${money(after)}`
  return `You and ${name} will be square`
}

export const balanceIn = (person: Person | undefined, currency: string): bigint =>
  person?.balances.find((b) => b.currency === currency)?.balanceMinor ?? 0n

/** The entry's short explanation, which exports will carry. */
export function describeDraft(draft: Draft): string {
  const name = draft.person?.name ?? ''
  switch (draft.shape) {
    case 'in':
    case 'out':
      return draft.category!.name
    case 'lent':
      return `Lent to ${name}`
    case 'borrow':
      return `Borrowed from ${name}`
    case 'repaid':
      return draft.repayment === 'in' ? `${name} paid you back` : `You paid ${name} back`
    case 'owed_to_you':
      return `Earlier debt from ${name}`
    case 'owed_by_you':
      return `Earlier debt to ${name}`
  }
}

/** Writes the entry through the ledger functions. Resolves to its id. */
export function record(client: LedgerClient, draft: Draft): Promise<string> {
  const facts = {
    bookId: draft.book.id,
    amountMinor: draft.amountMinor,
    currency: draft.currency,
    date: draft.date,
    description: describeDraft(draft),
    note: draft.note.trim() || undefined,
    requestId: draft.requestId,
  }
  if (draft.shape === 'owed_to_you' || draft.shape === 'owed_by_you') {
    if (draft.createsPerson) {
      return recordOpeningBalanceForNewPerson(client, {
        ...facts,
        counterpartyId: draft.person!.id,
        personId: draft.person!.id,
        personName: draft.person!.name,
        direction: draft.shape,
      }).then(async (id) => {
        // A number is a convenience, not part of the debt: if it cannot be saved
        // for good (not merely for now), the debt is still recorded.
        if (draft.personPhone) {
          try {
            await updatePerson(client, { id: draft.person!.id, phone: draft.personPhone })
          } catch (error) {
            if (isTransient(error)) throw error
          }
        }
        return id
      })
    }
    return recordOpeningBalance(client, {
      ...facts,
      counterpartyId: draft.person!.id,
      direction: draft.shape,
    })
  }
  const paid = { ...facts, accountId: draft.accountId! }
  if (draft.payment) {
    return recordPayment(client, {
      ...paid,
      counterpartyId: draft.person!.id,
      direction: draft.payment,
    })
  }
  // Left over from before the database decided: an entry already saved this way.
  switch (draft.shape) {
    case 'in':
      return recordMoneyIn(client, { ...paid, categoryId: draft.category!.id })
    case 'out':
      return recordMoneyOut(client, { ...paid, categoryId: draft.category!.id })
    case 'lent':
      return recordLend(client, { ...paid, counterpartyId: draft.person!.id })
    case 'borrow':
      return recordBorrow(client, { ...paid, counterpartyId: draft.person!.id })
    case 'repaid':
      return recordRepayment(client, {
        ...paid,
        counterpartyId: draft.person!.id,
        direction: draft.repayment!,
      })
  }
}

// ---------------------------------------------------------------------------
// Correcting an entry that was recorded. The Edit screen is the Add screen, filled
// in from the entry; saving goes through editEntry, which reverses the original
// and records the replacement in one transaction.
// ---------------------------------------------------------------------------

/**
 * The Add screen's draft for an entry already recorded, or undefined when the
 * screen cannot express it (a write-off, a transfer) and it can only be deleted.
 */
export function draftOf(detail: EntryDetail, setup: Setup): Draft | undefined {
  const book = setup.books.find((b) => b.id === detail.bookId)
  if (!book || detail.reversedBy || detail.reverses) return undefined
  const common = {
    requestId: '',
    book,
    amountMinor: detail.amountMinor,
    currency: detail.currency,
    date: detail.date,
    note: detail.note ?? '',
    accountId: setup.defaultAccounts[book.id],
  }
  const person = detail.person ?? undefined
  switch (detail.kind) {
    case 'money_in':
    case 'money_out': {
      const direction = detail.kind === 'money_in' ? 'income' : 'expense'
      const category = setup.categories.find(
        (c) => c.bookId === book.id && c.direction === direction && c.name === detail.category,
      )
      if (!category) return undefined
      return { ...common, shape: detail.kind === 'money_in' ? 'in' : 'out', category }
    }
    case 'lend':
      return { ...common, shape: 'lent', person, payment: 'to_them' }
    case 'repayment_out':
      return { ...common, shape: 'repaid', repayment: 'out', person, payment: 'to_them' }
    case 'borrow':
      return { ...common, shape: 'borrow', person, payment: 'from_them' }
    case 'repayment_in':
      return { ...common, shape: 'repaid', repayment: 'in', person, payment: 'from_them' }
    case 'adjustment':
      if (detail.systemKey !== 'opening_balance' || !person) return undefined
      return {
        ...common,
        accountId: undefined,
        shape: detail.effectMinor > 0n ? 'owed_to_you' : 'owed_by_you',
        person,
      }
    default:
      return undefined
  }
}

/** What an edited draft replaces its entry with. */
export function replacementOf(draft: Draft): Replacement {
  const facts = {
    amountMinor: draft.amountMinor,
    currency: draft.currency,
    date: draft.date,
    note: draft.note.trim() || undefined,
  }
  if (draft.shape === 'owed_to_you' || draft.shape === 'owed_by_you') {
    return {
      ...facts,
      type: 'opening_balance',
      description: describeDraft(draft),
      counterpartyId: draft.person!.id,
      direction: draft.shape,
    }
  }
  const paid = { ...facts, accountId: draft.accountId! }
  if (draft.shape === 'in' || draft.shape === 'out') {
    return {
      ...paid,
      type: draft.shape === 'in' ? 'money_in' : 'money_out',
      description: describeDraft(draft),
      categoryId: draft.category!.id,
    }
  }
  return {
    ...paid,
    type: 'payment',
    counterpartyId: draft.person!.id,
    direction: draft.payment!,
  }
}

// ---------------------------------------------------------------------------
// Optimistic figures. `sign` -1n takes a failed entry back out again, leaving
// any other entry still on its way in place.
// ---------------------------------------------------------------------------

const ACTIVITY_KIND = {
  lent: 'lend',
  borrow: 'borrow',
  owed_to_you: 'adjustment',
  owed_by_you: 'adjustment',
} as const

export function applyToPeople(people: Person[], draft: Draft, sign: 1n | -1n = 1n): Person[] {
  if (!draft.person) return people
  return people.map((person) => {
    if (person.counterpartyId !== draft.person!.id) return person
    const balance = balanceIn(person, draft.currency) + sign * balanceChange(draft)
    const others = person.balances.filter((b) => b.currency !== draft.currency)
    return {
      ...person,
      balances: [...others, { currency: draft.currency, balanceMinor: balance }],
      lastActivity:
        sign < 0n
          ? person.lastActivity
          : {
              kind:
                draft.shape === 'repaid'
                  ? (`repayment_${draft.repayment!}` as const)
                  : ACTIVITY_KIND[draft.shape as keyof typeof ACTIVITY_KIND],
              date: draft.date,
              recordedAt: new Date().toISOString(),
              description: describeDraft(draft),
              amountMinor: draft.amountMinor,
              currency: draft.currency,
            },
    }
  })
}

/** The fiscal year an entry dated `date` falls in. */
export function yearOf(date: string, startMonth: number): number {
  const [year, month, day] = date.split('-').map(Number)
  return fiscalYearOf(new Date(year!, month! - 1, day), startMonth)
}

export function applyToYear(
  rows: YearSummary[],
  draft: Draft,
  sign: 1n | -1n = 1n,
): YearSummary[] {
  if (draft.shape !== 'in' && draft.shape !== 'out') return rows
  const income = draft.shape === 'in' ? sign * draft.amountMinor : 0n
  const expense = draft.shape === 'out' ? sign * draft.amountMinor : 0n
  const existing = rows.find((r) => r.currency === draft.currency) ?? {
    bookId: draft.book.id,
    fiscalYear: yearOf(draft.date, draft.book.fiscalYearStartMonth),
    currency: draft.currency,
    incomeMinor: 0n,
    expenseMinor: 0n,
    netMinor: 0n,
    priorPeriodIncomeMinor: 0n,
    priorPeriodExpenseMinor: 0n,
    priorPeriodNetMinor: 0n,
  }
  return [
    ...rows.filter((r) => r.currency !== draft.currency),
    {
      ...existing,
      incomeMinor: existing.incomeMinor + income,
      expenseMinor: existing.expenseMinor + expense,
      netMinor: existing.netMinor + income - expense,
    },
  ].sort((a, b) => a.currency.localeCompare(b.currency))
}
