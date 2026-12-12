// Says that a newer version is ready. Updating is the user's tap, because a reload
// would lose anything half typed. What is saved and unsent is kept on the device.
import { useState, useSyncExternalStore } from 'react'
import { isStale, onStale } from '../lib/update.ts'

export function UpdateNotice({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const stale = useSyncExternalStore(onStale, isStale)
  const [later, setLater] = useState(false)
  if (!stale || later) return null
  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-20 border-b border-line bg-tint px-screen pt-[max(env(safe-area-inset-top),0.5rem)] pb-2"
    >
      <div className="mx-auto flex max-w-md items-center gap-2">
        <p className="min-w-0 flex-1 text-sm">A new version is ready.</p>
        <button type="button" className="min-h-11 px-2 text-sm text-deep" onClick={() => setLater(true)}>
          Later
        </button>
        <button
          type="button"
          className="min-h-11 rounded-full bg-primary px-4 text-sm font-semibold text-surface active:bg-deep"
          onClick={reload}
        >
          Update
        </button>
      </div>
    </div>
  )
}
