// A reload is modelled as what it is: the screen mounted from nothing, with only
// browser storage carried over. The first render must already be the right step.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { purgeAccount } from '../src/lib/account.ts'
import {
  ACCOUNT_GONE,
  codeTimeLeft,
  dropDeletedAccount,
  forgetPendingSignIn,
  loadPendingSignIn,
  noteDeletionStarted,
  OTP_TTL_SECONDS,
  requestCode,
  verifyCode,
} from '../src/lib/signIn.ts'
import { SignIn } from '../src/SignIn.tsx'
import { anonClient, createUser, pool } from './helpers.ts'

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
    clear: () => items.clear(),
  }
}
const session = memoryStorage()
const local = memoryStorage()

beforeEach(() => {
  session.clear()
  local.clear()
  vi.useRealTimers()
  vi.stubGlobal('sessionStorage', session)
  vi.stubGlobal('localStorage', local)
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await pool.end()
})

const render = (notice?: string) =>
  renderToStaticMarkup(createElement(SignIn, { client: anonClient(), notice }))
const onCodeStep = (html: string) => html.includes('autoComplete="one-time-code"')
const newEmail = () => `reload-${crypto.randomUUID()}@cashbook.local`

async function emailedCode(email: string): Promise<string> {
  const mail = 'http://127.0.0.1:54324/api/v1'
  for (let attempt = 0; attempt < 40; attempt++) {
    const found = await (await fetch(`${mail}/search?query=to:${email}`)).json()
    if (found.messages?.length) {
      const message = await (await fetch(`${mail}/message/${found.messages[0].ID}`)).json()
      return /\b\d{6}\b/.exec(message.Text)![0]
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('no email arrived')
}

const exists = async (email: string) =>
  (await pool.query('select 1 from auth.users where email = $1', [email])).rowCount === 1

describe('reloading during sign-in', () => {
  it('starts on the email step when nothing is pending', () => {
    expect(onCodeStep(render())).toBe(false)
  })

  it('comes back to the code field, and the emailed code still works', async () => {
    const email = newEmail()
    expect((await requestCode(anonClient(), email)).status).toBe('sent')

    const html = render()
    expect(onCodeStep(html)).toBe(true)
    expect(html).toContain(email)

    // A new client, as after a reload: it knows only what storage holds.
    const client = anonClient()
    const pending = loadPendingSignIn()!
    expect(await verifyCode(client, pending.email, await emailedCode(email))).toBeNull()
    expect((await client.auth.getUser()).data.user?.email).toBe(email)
    expect(loadPendingSignIn()).toBeNull()
  })

  it('does not offer a code that has expired, but keeps the address', async () => {
    const email = newEmail()
    await requestCode(anonClient(), email)
    const sentAt = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })

    vi.setSystemTime(sentAt + (OTP_TTL_SECONDS - 30) * 1000)
    expect(onCodeStep(render())).toBe(true)

    vi.setSystemTime(sentAt + (OTP_TTL_SECONDS + 30) * 1000)
    const html = render()
    expect(onCodeStep(html)).toBe(false)
    expect(html).toContain(`value="${email}"`)
    expect(html).toContain('code has expired')
  })

  it('distrusts an expiry further off than a code can live', () => {
    const now = 1_000_000
    const pending = { email: 'a@b.c', expiresAt: now + OTP_TTL_SECONDS * 1000 }
    expect(codeTimeLeft(pending, now)).toBe(OTP_TTL_SECONDS * 1000)
    expect(codeTimeLeft(pending, now - 1)).toBe(0)
    expect(codeTimeLeft(pending, pending.expiresAt)).toBe(0)
  })

  it('survives unreadable or blocked storage', () => {
    session.setItem('cashbook.pendingSignIn', '{not json')
    expect(onCodeStep(render())).toBe(false)
    vi.stubGlobal('sessionStorage', undefined)
    expect(onCodeStep(render())).toBe(false)
    expect(() => forgetPendingSignIn()).not.toThrow()
  })

  it('assumes the same code lifetime as the server configuration', () => {
    const config = readFileSync('supabase/config.toml', 'utf8')
    expect(Number(/^otp_expiry = (\d+)/m.exec(config)![1])).toBe(OTP_TTL_SECONDS)
  })
})

describe('signing in to an account that no longer exists', () => {
  it('says so after a deletion whose answer was lost, and creates nothing', async () => {
    let drop = true
    const user = await createUser(async (input, init) => {
      const response = await fetch(input, init)
      if (drop && String(input).includes('/rpc/purge_my_account')) {
        drop = false
        throw new TypeError('network down')
      }
      return response
    })
    await expect(purgeAccount(user.client)).rejects.toBeTruthy()
    expect(await exists(user.email)).toBe(false)

    // Later, signed out, they try to get back in.
    const first = await requestCode(anonClient(), user.email.toUpperCase())
    expect(first.status).toBe('account_gone')
    expect(await exists(user.email)).toBe(false)
    expect(loadPendingSignIn()).toBeNull()

    // Asking again is a deliberate new start.
    expect((await requestCode(anonClient(), user.email)).status).toBe('sent')
    expect(await exists(user.email)).toBe(true)
  })

  it('sends a code as usual if the deletion never happened', async () => {
    const user = await createUser()
    noteDeletionStarted(user.email)
    expect((await requestCode(anonClient(), user.email)).status).toBe('sent')
    expect(local.getItem('cashbook.deletionStarted')).toBeNull()
  })

  it('remembers nothing once a deletion succeeds', async () => {
    const user = await createUser()
    await purgeAccount(user.client)
    expect(local.getItem('cashbook.deletionStarted')).toBeNull()
  })

  it('recognises a stored session whose account is gone', async () => {
    const user = await createUser()
    expect(await dropDeletedAccount(user.client)).toBe(false)

    // Deleted from somewhere else, while this client keeps its session.
    const { data } = await user.client.auth.getSession()
    const elsewhere = anonClient()
    await elsewhere.auth.setSession(data.session!)
    expect((await elsewhere.rpc('purge_my_account')).error).toBeNull()

    expect(await dropDeletedAccount(user.client)).toBe(true)
    expect((await user.client.auth.getSession()).data.session).toBeNull()
    expect(render(ACCOUNT_GONE)).toContain('This account no longer exists')
  })
})
