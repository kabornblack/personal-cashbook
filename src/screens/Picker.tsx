// A full-screen list for choosing a person or a category. The name field is not
// focused by itself: the OS keyboard should appear only when asked for.
import { type FormEvent, useEffect, useState } from 'react'
import { cleanPhone } from '../lib/phone.ts'
import { Avatar } from '../ui/parts.tsx'

export interface Choice {
  id: string
  name: string
  /** What tells two people of one name apart. */
  detail?: string
  /** The colour class of the detail: they owe you, you owe them, or neither. */
  tone?: string
}

export function Picker({
  title,
  choices,
  avatars = false,
  pinned = 0,
  onPick,
  onClose,
  onCreate,
}: {
  title: string
  choices: Choice[]
  avatars?: boolean
  /** How many choices at the front are recent ones, shown first until the user types. */
  pinned?: number
  onPick: (id: string) => void
  onClose: () => void
  /** When given, a name can be added. If the list has it already, the user is asked. */
  onCreate?: (name: string, phone?: string) => void
}) {
  const [typed, setTyped] = useState('')
  const [phoneTyped, setPhoneTyped] = useState('')
  const phone = cleanPhone(phoneTyped)
  const wanted = typed.trim().toLowerCase()
  const shown = choices.filter((c) => c.name.toLowerCase().includes(wanted))
  const same = choices.filter((c) => c.name.toLowerCase() === wanted)
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!onCreate || wanted === '' || !phone.ok) return
    // Only the user can say whether it is the same person.
    if (same.length > 0) return setAsking(true)
    onCreate(typed.trim(), phone.phone ?? undefined)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-10 overflow-y-auto bg-ground"
    >
      <div className="mx-auto max-w-md px-screen pt-[max(env(safe-area-inset-top),0.75rem)] pb-8">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <button type="button" className="min-h-11 min-w-11 text-primary" onClick={onClose}>
            Close
          </button>
        </div>
        {onCreate && (
          <form onSubmit={submit} className="mt-3">
            <label className="block text-sm text-muted">
              Name
              <input
                className="mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-4 text-base text-ink"
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value)
                  setAsking(false)
                }}
                autoCapitalize="words"
                autoComplete="off"
                enterKeyHint="done"
                placeholder="Search or add"
              />
            </label>
            <label className="mt-2 block text-sm text-muted">
              Phone (optional)
              <input
                className="mt-1 block min-h-12 w-full rounded-control border border-line bg-surface px-4 text-base text-ink"
                value={phoneTyped}
                onChange={(e) => setPhoneTyped(e.target.value)}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="+372 5555 1234"
              />
            </label>
            {!phone.ok && (
              <p role="alert" className="mt-1 text-sm text-negative">
                {phone.reason}
              </p>
            )}
            {wanted !== '' && !asking && (
              <button
                disabled={!phone.ok}
                className="mt-2 min-h-12 w-full rounded-control bg-primary font-semibold text-surface active:bg-deep disabled:bg-tint disabled:text-muted"
              >
                Add “{typed.trim()}”
              </button>
            )}
            {asking && (
              <div role="group" aria-label="Same person?" className="mt-3 rounded-card border border-line bg-surface p-3">
                <p className="text-sm">
                  You already have {same.length > 1 ? 'people' : 'someone'} called “{typed.trim()}”.
                  Is this the same person?
                </p>
                {same.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="mt-2 min-h-12 w-full rounded-control border border-line bg-ground px-3 text-left font-medium"
                    onClick={() => onPick(c.id)}
                  >
                    Yes, {c.name}
                    {c.detail && <span className="font-normal text-muted"> — {c.detail}</span>}
                  </button>
                ))}
                <button
                  type="button"
                  className="mt-2 min-h-12 w-full rounded-control bg-primary px-3 font-semibold text-surface active:bg-deep"
                  onClick={() => onCreate(typed.trim(), phone.ok ? (phone.phone ?? undefined) : undefined)}
                >
                  No, a different {typed.trim()}
                </button>
              </div>
            )}
          </form>
        )}
        {(() => {
          const row = (c: Choice) => (
            <li key={c.id}>
              <button
                type="button"
                className="flex min-h-14 w-full items-center gap-3 py-2 text-left active:bg-tint"
                onClick={() => onPick(c.id)}
              >
                {avatars && <Avatar name={c.name} />}
                <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
                {/* Where they stand, for everyone: it also tells two of one name apart. */}
                <span className={`shrink-0 text-sm ${c.tone ?? 'text-muted'}`}>
                  {c.detail}
                </span>
              </button>
            </li>
          )
          // The first `pinned` choices are the recent ones, so what is shown is
          // just the list, with a heading where each part starts.
          const lead = wanted ? 0 : pinned
          const title = (t: string) => <li className="pt-3 pb-1 text-sm text-muted">{t}</li>
          return (
            <ul className="mt-3 divide-y divide-line">
              {shown.map((c, i) => [
                lead > 0 && i === 0 && title('Recent'),
                lead > 0 && i === lead && title('Everyone else'),
                row(c),
              ])}
            </ul>
          )
        })()}
        {choices.length === 0 && onCreate && (
          <p className="mt-3 text-muted">No one yet. Type a name to add them.</p>
        )}
      </div>
    </div>
  )
}
