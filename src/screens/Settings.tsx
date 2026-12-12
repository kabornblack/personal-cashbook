// A placeholder: settings are a later slice. Signing out has to live somewhere.
import { buildLabel } from '../lib/build.ts'
import type { LedgerClient } from '../lib/ledger/index.ts'

export function Settings({ client }: { client: LedgerClient }) {
  return (
    <main className="mx-auto max-w-md px-screen pt-[max(env(safe-area-inset-top),0.5rem)]">
      <header className="flex items-center gap-4">
        <a href="#/" className="flex min-h-11 items-center font-medium text-primary">
          Back
        </a>
        <h1 className="font-display text-xl font-semibold">Settings</h1>
      </header>
      <p className="mt-4 text-muted">Nothing to set up here yet.</p>
      <button
        type="button"
        className="mt-4 min-h-12 w-full rounded-control border border-line bg-surface font-medium"
        onClick={() => void client.auth.signOut()}
      >
        Sign out
      </button>
      <p className="mt-8 text-center text-xs text-muted" data-testid="version">
        Version {buildLabel()}
      </p>
    </main>
  )
}
