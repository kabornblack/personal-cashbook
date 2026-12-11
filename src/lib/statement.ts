/**
 * What the statement and entry lists say, worked out from rows the database
 * returned. Nothing here writes, and nothing re-words what the server wrote: the
 * description of an entry is shown exactly as stored.
 */
import { formatMoney } from './ledger/money.ts'

/** One recorded entry, seen from the page it is listed on. */
export interface EntryRow {
  id: string
  number: number
  /** 'YYYY-MM-DD' */
  date: string
  recordedAt: string
  /** As the server wrote it. */
  description: string
  kind: string
  note: string | null
  sourceDocRef: string | null
  reverses: string | null
  reversedBy: string | null
  replaces: string | null
  currency: string
  /**
   * What it did to the thing the page is about, signed: a person's balance (positive
   * means they owe you more), or the business's net (positive means money in).
   */
  effectMinor: bigint
  /** What the row writes as its amount, when that is not the effect (Recent). */
  shownMinor?: bigint
  /** The category, for business entries. */
  category?: string
}

export interface StatementRow extends EntryRow {
  /** What the person owed you (negative: you owed them) once this entry was in. */
  balanceAfterMinor: bigint
}

/**
 * Oldest first in, newest first out, each with the running balance after it. The
 * balance follows the order entries were recorded in, which is their number, and
 * counts cancelled entries and their cancellations alike: they net to nothing.
 */
export function withRunningBalance(rows: readonly EntryRow[]): StatementRow[] {
  const running = new Map<string, bigint>()
  return [...rows]
    .sort((a, b) => a.number - b.number)
    .map((row) => {
      const balance = (running.get(row.currency) ?? 0n) + row.effectMinor
      running.set(row.currency, balance)
      return { ...row, balanceAfterMinor: balance }
    })
    .reverse()
}

/** "they owe you €5.00", "you owe them €5.00", "settled". */
export function balanceWords(balanceMinor: bigint, currency: string): string {
  if (balanceMinor > 0n) return `they owe you ${formatMoney(balanceMinor, currency)}`
  if (balanceMinor < 0n) return `you owe them ${formatMoney(-balanceMinor, currency)}`
  return 'settled'
}

/** "Tom owes you EUR 450", "You owe Tom EUR 180", or "Settled". */
export function position(name: string, balances: Array<{ currency: string; balanceMinor: bigint }>) {
  const open = balances.filter((b) => b.balanceMinor !== 0n)
  if (open.length === 0) return ['Settled']
  return open.map((b) =>
    b.balanceMinor > 0n
      ? `${name} owes you ${formatMoney(b.balanceMinor, b.currency)}`
      : `You owe ${name} ${formatMoney(-b.balanceMinor, b.currency)}`,
  )
}

/**
 * How an entry stands in the history, said plainly. A cancelled entry is never
 * hidden: it stays in the list, marked, beside the entry that cancels it.
 */
export function standing(row: EntryRow, among: readonly EntryRow[]): string | null {
  const byId = (id: string | null) => among.find((r) => r.id === id)
  if (row.reversedBy) {
    const replacement = among.find((r) => r.replaces === row.id)
    const cancelling = byId(row.reversedBy)
    if (replacement) return `Changed: now entry ${replacement.number}`
    return cancelling ? `Cancelled by entry ${cancelling.number}` : 'Cancelled'
  }
  if (row.reverses) {
    const original = byId(row.reverses)
    return original ? `Cancels entry ${original.number}` : 'Cancels an earlier entry'
  }
  if (row.replaces) {
    const original = byId(row.replaces)
    return original ? `Replaces entry ${original.number}` : 'Replaces an earlier entry'
  }
  return null
}

/** True for an entry that no longer counts for anything on its own. */
export const isCancelled = (row: EntryRow) => row.reversedBy !== null || row.reverses !== null

/** A reminder worded the same for WhatsApp and SMS. */
export function reminderText(name: string, owedMinor: bigint, currency: string): string {
  return `Hi ${name}, a friendly reminder that you owe me ${formatMoney(owedMinor, currency)}. Thank you!`
}

export function whatsappLink(phone: string | null, text: string): string {
  const digits = (phone ?? '').replace(/\D/g, '')
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

export function smsLink(phone: string | null, text: string): string {
  // "&body" works on iPhone and Android alike.
  return `sms:${(phone ?? '').replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(text)}`
}

/** The first and last day (exclusive) of a fiscal year, as 'YYYY-MM-DD'. */
export function yearBounds(year: number, startMonth: number): { from: string; to: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  return { from: `${year}-${pad(startMonth)}-01`, to: `${year + 1}-${pad(startMonth)}-01` }
}

/** The last day of a fiscal year, as 'YYYY-MM-DD'. */
export function yearEnd(year: number, startMonth: number): string {
  const { to } = yearBounds(year, startMonth)
  const [y, m, d] = to.split('-').map(Number)
  const last = new Date(Date.UTC(y!, m! - 1, d! - 1))
  return last.toISOString().slice(0, 10)
}
