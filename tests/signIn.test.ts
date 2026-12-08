// A restart is modelled as the screen mounted from nothing, with only
// localStorage carried over. The first render must already be the right step.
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
const local = memoryStorage()

beforeEach(() => {
  local.clear()
  vi.useRealTimers()
  vi.stubGlobal('localStorage', local)
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await pool.end()
})

const render = (notice?: string) =>
  renderToStaticMarkup(createElement(SignIn, { client: anonClient(), notice }))
const onCodeStep = (html: string) => html.includes('autoComplete="one-time-code"')
const newEmail = () => `restart-${crypto.randomUUID()}@cashbook.local`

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

describe('restarting during sign-in', () => {
  it('starts on the email step when nothing is pending', () => {
    expect(onCodeStep(render())).toBe(false)
  })

  it('comes back to the code field, and the emailed code still works', async () => {
    const { email } = await createUser()
    // sessionStorage does not outlive a closed app, so nothing may depend on it.
    vi.stubGlobal('sessionStorage', undefined)
    expect((await requestCode(anonClient(), email)).status).toBe('sent')

    const html = render()
    expect(onCodeStep(html)).toBe(true)
    expect(html).toContain(email)

    // A new client, as after a restart: it knows only what storage holds.
    const client = anonClient()
    const pending = loadPendingSignIn()!
    expect(await verifyCode(client, pending.email, await emailedCode(email))).toBeNull()
    expect((await client.auth.getUser()).data.user?.email).toBe(email)
    expect(loadPendingSignIn()).toBeNull()
  })

  it('does not offer a code that has expired, but keeps the address', async () => {
    const { email } = await createUser()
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
    local.setItem('cashbook.pendingSignIn', '{not json')
    expect(onCodeStep(render())).toBe(false)
    vi.stubGlobal('localStorage', undefined)
    expect(onCodeStep(render())).toBe(false)
    expect(() => forgetPendingSignIn()).not.toThrow()
  })

  it('assumes the same code lifetime as the server configuration', () => {
    const config = readFileSync('supabase/config.toml', 'utf8')
    expect(Number(/^otp_expiry = (\d+)/m.exec(config)![1])).toBe(OTP_TTL_SECONDS)
  })
})

/** How many messages the local mail catcher holds for an address. */
const mailCount = async (email: string) =>
  (await (await fetch(`http://127.0.0.1:54324/api/v1/search?query=to:${email}`)).json())
    .messages_count as number

describe('an address with no account', () => {
  it('is named, and nothing is created, sent or remembered', async () => {
    const email = newEmail()
    expect(await requestCode(anonClient(), email)).toEqual({ status: 'no_account' })
    expect(await exists(email)).toBe(false)
    expect(await mailCount(email)).toBe(0)
    expect(loadPendingSignIn()).toBeNull()
  })

  it('gets an account only on the deliberate second request', async () => {
    const email = newEmail()
    await requestCode(anonClient(), email)
    expect((await requestCode(anonClient(), email, { create: true })).status).toBe('sent')

    const client = anonClient()
    expect(await verifyCode(client, email, await emailedCode(email))).toBeNull()
    // A new account lands on a usable app.
    expect((await client.from('books').select('id')).data).toHaveLength(2)
  })

  it('can ask for a new code if the first one for a new account was never used', async () => {
    const email = newEmail()
    await requestCode(anonClient(), email, { create: true })
    await emailedCode(email)
    // The local server allows one email per address per second.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect((await requestCode(anonClient(), email)).status).toBe('sent')
  })

  it('finds an existing account whatever the capitals', async () => {
    const { email } = await createUser()
    expect((await requestCode(anonClient(), email.toUpperCase())).status).toBe('sent')
  })
})

describe('an account that no longer exists', () => {
  it('is reported like any unknown address, even after a lost answer', async () => {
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

    // Any device, no memory of the deletion needed.
    expect(await requestCode(anonClient(), user.email)).toEqual({ status: 'no_account' })
    expect(await exists(user.email)).toBe(false)
  })

  it('leaves no address behind on the device', async () => {
    const user = await createUser()
    await purgeAccount(user.client)
    expect(local.getItem('cashbook.pendingSignIn')).toBeNull()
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
