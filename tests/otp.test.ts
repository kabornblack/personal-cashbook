// Amendment F end to end: ask for a code, read the real email from the local
// inbox, type the code in. This is also a true first sign-up (amendment B).
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { anonClient, must } from './helpers.ts'

// The local stack's test inbox (Mailpit).
const INBOX = 'http://127.0.0.1:54324/api/v1'

async function latestMail(to: string, seen: Set<string>) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = (await (
      await fetch(`${INBOX}/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json()) as { messages: Array<{ ID: string }> }
    const next = found.messages.find((m) => !seen.has(m.ID))
    if (next) {
      seen.add(next.ID)
      return (await (await fetch(`${INBOX}/message/${next.ID}`)).json()) as {
        Subject: string
        HTML: string
        Text: string
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`No email arrived for ${to}`)
}

describe('six-digit email sign-in', () => {
  it('works for a new address and again for the same one, with no link to click', async () => {
    const email = `otp-${randomUUID()}@cashbook.local`
    const seen = new Set<string>()

    for (const round of ['sign-up', 'return visit']) {
      const client = anonClient()
      const sent = await client.auth.signInWithOtp({ email })
      expect(sent.error, round).toBeNull()

      const mail = await latestMail(email, seen)
      expect(mail.Subject).toBe('Your Cashbook code')
      expect(mail.HTML, round).not.toMatch(/href=|https?:\/\//)
      const code = /<strong>(\d{6})<\/strong>/.exec(mail.HTML)?.[1]
      expect(code, round).toMatch(/^\d{6}$/)

      const wrong = code === '000000' ? '000001' : '000000'
      const refused = await client.auth.verifyOtp({ email, token: wrong, type: 'email' })
      expect(refused.error).not.toBeNull()

      const verified = await client.auth.verifyOtp({ email, token: code!, type: 'email' })
      expect(verified.error, round).toBeNull()
      expect(must(await client.from('books').select('kind').order('kind'))).toEqual([
        { kind: 'personal' },
        { kind: 'fie' },
      ])
      // The local auth server allows one email per address per second.
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  })
})
