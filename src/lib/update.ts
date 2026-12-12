// Noticing that a newer version of the app is ready. The service worker installs
// it in the background and takes over at once (vite.config.ts), so the next
// launch is already new; the page that is open is still the old one, and says so.
// Started from main.tsx, before the first paint, so that no change of worker is
// missed. It must stay tiny.

/** How often a page left open asks again. Coming back to the app also asks. */
const EVERY = 60 * 60 * 1000

let stale = false
const listeners = new Set<() => void>()

export const isStale = () => stale

export function onStale(changed: () => void) {
  listeners.add(changed)
  return () => void listeners.delete(changed)
}

export function watchForUpdates(
  worker: ServiceWorkerContainer | undefined = navigator.serviceWorker,
) {
  if (!worker) return
  // With no worker yet this is the first install, which is not an update.
  let controlled = !!worker.controller
  worker.addEventListener('controllerchange', () => {
    if (controlled) {
      stale = true
      listeners.forEach((changed) => changed())
    }
    controlled = true
  })
  void worker.ready.then((registration) => {
    const check = () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {})
    }
    // A home-screen app is often resumed, not reopened, so nothing else would ask.
    document.addEventListener('visibilitychange', check)
    setInterval(check, EVERY)
    check()
  })
}
