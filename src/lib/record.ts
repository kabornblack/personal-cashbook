// Sends a saved entry to the ledger. Only the sender uses it, so it is kept out of
// entry.ts, which the Add screen loads before anything else: the write functions
// are not needed for the first paint (see check-budget.ts).
import { describeDraft, type Draft } from './entry.ts'
import {
  type LedgerClient,
  recordBorrow,
  recordLend,
  recordMoneyIn,
  recordMoneyOut,
  recordOpeningBalance,
  recordOpeningBalanceForNewPerson,
  recordPayment,
  recordRepayment,
} from './ledger/index.ts'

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
        personPhone: draft.personPhone,
        direction: draft.shape,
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
