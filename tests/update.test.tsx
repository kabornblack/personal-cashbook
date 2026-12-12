// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildLabel } from '../src/lib/build.ts'
import { watchForUpdates } from '../src/lib/update.ts'
import { UpdateNotice } from '../src/ui/UpdateNotice.tsx'

afterEach(cleanup)

describe('the new-version notice', () => {
  it('says nothing until there is one, then updates only when asked', async () => {
    const target = new EventTarget()
    const worker = Object.assign(target, {
      controller: {},
      ready: new Promise(() => {}),
    }) as unknown as ServiceWorkerContainer
    watchForUpdates(worker)
    const reload = vi.fn()
    const person = userEvent.setup()
    render(<UpdateNotice reload={reload} />)
    expect(screen.queryByRole('alert')).toBeNull()

    target.dispatchEvent(new Event('controllerchange'))
    expect((await screen.findByRole('alert')).textContent).toContain('A new version is ready.')
    expect(reload).not.toHaveBeenCalled()
    await person.click(screen.getByRole('button', { name: 'Update' }))
    expect(reload).toHaveBeenCalledOnce()

    await person.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the build identifier', () => {
  it('names the commit and when it was built', () => {
    expect(buildLabel({ sha: 'abc1234', builtAt: '2026-12-12T14:05:00.000Z' })).toBe(
      'abc1234, built 12 Dec 2026, 14:05 UTC',
    )
    expect(buildLabel({ sha: 'dev', builtAt: '' })).toBe('dev')
  })
})
