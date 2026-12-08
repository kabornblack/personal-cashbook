// A full-screen list for choosing a person or a category. The name field is not
// focused by itself: the OS keyboard should appear only when asked for.
import { type FormEvent, useEffect, useState } from 'react'
import { Avatar } from '../ui/parts.tsx'

export interface Choice {
  id: string
  name: string
}

export function Picker({
  title,
  choices,
  avatars = false,
  onPick,
  onClose,
  onCreate,
}: {
  title: string
  choices: Choice[]
  avatars?: boolean
  onPick: (id: string) => void
  onClose: () => void
  /** When given, a name that is not in the list can be added. */
  onCreate?: (name: string) => Promise<void>
}) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const wanted = typed.trim().toLowerCase()
  const shown = choices.filter((c) => c.name.toLowerCase().includes(wanted))
  const exact = choices.find((c) => c.name.toLowerCase() === wanted)

  useEffect(() => {
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (exact) return onPick(exact.id)
    if (!onCreate || wanted === '' || busy) return
    setBusy(true)
    setError('')
    try {
      await onCreate(typed.trim())
    } catch (problem) {
      setError(`Could not add them: ${(problem as Error).message}`)
      setBusy(false)
    }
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
                onChange={(e) => setTyped(e.target.value)}
                autoCapitalize="words"
                autoComplete="off"
                enterKeyHint="done"
              />
            </label>
            {wanted !== '' && !exact && (
              <button
                disabled={busy}
                className="mt-2 min-h-12 w-full rounded-control bg-primary font-semibold text-surface active:bg-deep"
              >
                Add “{typed.trim()}”
              </button>
            )}
            {error && (
              <p role="alert" className="mt-2 text-sm text-negative">
                {error}
              </p>
            )}
          </form>
        )}
        <ul className="mt-3 divide-y divide-line">
          {shown.map((choice) => (
            <li key={choice.id}>
              <button
                type="button"
                className="flex min-h-14 w-full items-center gap-3 py-2 text-left"
                onClick={() => onPick(choice.id)}
              >
                {avatars && <Avatar name={choice.name} />}
                <span className="flex-1 truncate font-medium">{choice.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {choices.length === 0 && onCreate && (
          <p className="mt-3 text-muted">No one yet. Type a name to add them.</p>
        )}
      </div>
    </div>
  )
}
