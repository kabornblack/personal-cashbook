/**
 * Where a screen puts what was saved. Until the sender has loaded, items are
 * written to the outbox and held; it takes them over, in order, when it connects.
 */
import { cachePerson, keepInOutbox } from './device.ts'
import { isNewPerson, newcomer, personOfDraft, type Queued } from './entry.ts'

type Sender = (item: Queued) => void

export interface Inbox {
  send: Sender
  /** Hands over what is held, then everything sent afterwards. Returns disconnect. */
  connect(sender: Sender): () => void
  /** True while an item is held, not yet handed to a sender. */
  holds(requestId: string): boolean
}

export function createInbox(userId: string): Inbox {
  let sender: Sender | undefined
  // In memory as well as on the device, in case storage is full or unavailable.
  let held: Queued[] = []
  return {
    send(item) {
      if (sender) return sender(item)
      held.push(item)
      keepInOutbox(userId, item)
      if (isNewPerson(item)) cachePerson(userId, newcomer(item))
      else if (item.createsPerson) cachePerson(userId, personOfDraft(item))
    },
    connect(next) {
      for (const item of held) next(item)
      held = []
      sender = next
      return () => {
        sender = undefined
      }
    },
    holds: (requestId) => held.some((item) => item.requestId === requestId),
  }
}
