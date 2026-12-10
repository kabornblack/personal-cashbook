/**
 * A phone number as people type it, made into the one form both WhatsApp and SMS
 * links need: a plus sign, the country code, and digits only. Nothing is guessed:
 * a number without a country code is refused, because "5555 1234" opens the wrong
 * conversation, or none.
 */
export type Phone = { ok: true; phone: string | null } | { ok: false; reason: string }

export function cleanPhone(input: string): Phone {
  const typed = input.trim()
  if (typed === '') return { ok: true, phone: null }
  const international = typed.replace(/^\s*00/, '+')
  if (!international.startsWith('+')) {
    return { ok: false, reason: 'Start with the country code, for example +372 5555 1234' }
  }
  if (/[^\d\s()./-]/.test(international.slice(1))) {
    return { ok: false, reason: 'A phone number has only digits, spaces and dashes' }
  }
  const digits = international.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    return { ok: false, reason: 'That does not look like a full phone number' }
  }
  return { ok: true, phone: `+${digits}` }
}
