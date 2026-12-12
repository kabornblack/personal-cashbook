// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.resetModules())

/** A stand-in for navigator.serviceWorker. */
function container(controller: object | null) {
  const target = new EventTarget()
  const update = vi.fn(() => Promise.resolve())
  const worker = Object.assign(target, {
    controller,
    ready: Promise.resolve({ update }),
  }) as unknown as ServiceWorkerContainer
  return { worker, update, change: () => target.dispatchEvent(new Event('controllerchange')) }
}

describe('noticing a new version', () => {
  it('does not call the first install an update', async () => {
    const { watchForUpdates, isStale } = await import('./update.ts')
    const sw = container(null)
    watchForUpdates(sw.worker)
    sw.change()
    expect(isStale()).toBe(false)
    // The next change of worker is one.
    sw.change()
    expect(isStale()).toBe(true)
  })

  it('tells the page when a new worker takes over', async () => {
    const { watchForUpdates, isStale, onStale } = await import('./update.ts')
    const sw = container({})
    const told = vi.fn()
    onStale(told)
    watchForUpdates(sw.worker)
    expect(isStale()).toBe(false)
    sw.change()
    expect(isStale()).toBe(true)
    expect(told).toHaveBeenCalledOnce()
  })

  it('asks for an update at once, and again each time the app comes back', async () => {
    const { watchForUpdates } = await import('./update.ts')
    const sw = container({})
    watchForUpdates(sw.worker)
    await vi.waitFor(() => expect(sw.update).toHaveBeenCalledTimes(1))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sw.update).toHaveBeenCalledTimes(2)
  })

  it('does nothing where there are no service workers', async () => {
    const { watchForUpdates } = await import('./update.ts')
    expect(() => watchForUpdates(undefined)).not.toThrow()
  })
})
