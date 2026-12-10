import { describe, expect, it } from 'vitest'
import { closingLines, csvOf, CSV_COLUMNS, pdfOf, wrap } from './exporting.ts'
import type { ExportRow } from './history.ts'
import { cleanPhone } from './phone.ts'
import { buildPdf, pdfString, textWidth } from './pdf.ts'

const row = (number: number, extra: Partial<ExportRow> = {}): ExportRow => ({
  number,
  date: '2026-03-01',
  sourceDocRef: 'Invoice 42',
  description: 'Sales',
  kind: 'Money in',
  person: '',
  debitAccount: 'Default account',
  creditAccount: 'Sales',
  amountMinor: 10_050n,
  currency: 'EUR',
  netEffectMinor: 10_050n,
  note: '',
  status: '',
  recordedAt: '2026-03-01T10:00:00+00:00',
  ...extra,
})

const meta = {
  bookName: 'Business',
  year: 2026,
  generatedOn: '2026-12-10',
  totals: [
    {
      currency: 'EUR',
      incomeMinor: 10_050n,
      expenseMinor: 0n,
      netMinor: 10_050n,
      priorPeriodIncomeMinor: 0n,
      priorPeriodExpenseMinor: 0n,
      priorPeriodNetMinor: 0n,
    },
  ],
}

describe('csvOf', () => {
  const parse = (csv: string) => csv.replace('\uFEFF', '').split('\r\n').filter(Boolean)

  it('has a header and one line per entry, with the fields a ledger needs', () => {
    const lines = parse(csvOf([row(1), row(2, { kind: 'Opening balance', netEffectMinor: 0n })]))
    expect(lines[0]).toBe(CSV_COLUMNS.join(','))
    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe(
      '1,2026-03-01,Invoice 42,Sales,Money in,,Default account,Sales,100.50,EUR,100.50,,,2026-03-01T10:00:00+00:00',
    )
    // An entry that does not count towards the net has that cell blank.
    expect(lines[2]!.split(',')[10]).toBe('')
  })

  it('quotes what needs it and starts with a byte-order mark', () => {
    const csv = csvOf([row(1, { description: 'Fuel, "premium"\nand more' })])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"Fuel, ""premium""\nand more"')
  })

  it('stops a spreadsheet running text as a formula', () => {
    const csv = csvOf([row(1, { description: '=HYPERLINK("x")', note: '+1', sourceDocRef: '@a' })])
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(",'+1,")
    expect(csv).toContain(",'@a,")
  })

  it('keeps negative amounts as numbers, not text', () => {
    const csv = csvOf([row(1, { netEffectMinor: -2_000n })])
    expect(csv).toContain(',-20.00,')
  })

  it('carries a cancelled entry and what cancels it', () => {
    const csv = csvOf([
      row(1, { status: 'Cancelled by entry 2' }),
      row(2, { status: 'Cancels entry 1', netEffectMinor: -10_050n }),
    ])
    expect(csv).toContain('Cancelled by entry 2')
    expect(csv).toContain('Cancels entry 1')
  })
})

describe('closingLines', () => {
  it('says when there are no prior-year adjustments, and shows them when there are', () => {
    expect(closingLines(meta.totals)).toEqual([
      'Money in EUR 100.50, money out EUR 0.00, net EUR 100.50',
      'No prior-year adjustments are included',
    ])
    const lines = closingLines([
      { ...meta.totals[0]!, priorPeriodIncomeMinor: 500n, priorPeriodNetMinor: 500n },
    ])
    expect(lines[1]).toBe(
      'Includes prior-year adjustments: in EUR 5.00, out EUR 0.00, net EUR 5.00',
    )
  })
})

describe('the PDF', () => {
  const text = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('')

  it('is a well-formed file whose cross-reference table points at every object', () => {
    const pdf = text(pdfOf([row(1), row(2)], meta))
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true)
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1])
    expect(pdf.slice(start, start + 4)).toBe('xref')
    const entries = [...pdf.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)]
    expect(entries.length).toBeGreaterThan(5)
    entries.forEach((m, i) => {
      expect(pdf.slice(Number(m[1]), Number(m[1]) + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`)
    })
    expect(pdf).toContain('/Count 1')
  })

  it('has every entry, its number, document and description, and the closing figures', () => {
    const pdf = text(pdfOf([row(1), row(2, { description: 'Fuel', sourceDocRef: 'Receipt 7' })], meta))
    expect(pdf).toContain('(Cash book entries, 2026)')
    expect(pdf).toContain('Money in EUR 100.50, money out EUR 0.00, net EUR 100.50')
    expect(pdf).toContain('(Invoice 42)')
    expect(pdf).toContain('(Receipt 7)')
    expect(pdf).toContain('(Fuel)')
    expect(pdf).toContain('Page 1 of 1. 2 entries.')
    expect(pdf).toContain('accountant')
  })

  it('goes on to more pages when there are many entries, and numbers them', () => {
    const many = Array.from({ length: 200 }, (_, i) => row(i + 1, { description: `Sale ${i + 1}` }))
    const pdf = text(pdfOf(many, meta))
    const pages = Number(/\/Count (\d+)/.exec(pdf)![1])
    expect(pages).toBeGreaterThan(2)
    expect(pdf).toContain(`Page ${pages} of ${pages}. 200 entries.`)
    expect(pdf).toContain('(Sale 200)')
  })

  it('writes Estonian letters as single bytes and escapes brackets', () => {
    expect(pdfString('Õun, šokolaad, žetoon (ä/ö/ü)')).toBe('\xd5un, \x9aokolaad, \x9eetoon \\(\xe4/\xf6/\xfc\\)')
    expect(pdfString('日本')).toBe('??')
  })

  it('states an empty year plainly', () => {
    expect(text(pdfOf([], meta))).toContain('No entries are dated in 2026.')
  })

  it('has valid structure even with no pages given text', () => {
    const bytes = buildPdf([{ texts: [] }], { width: 100, height: 100 }, { title: 'x' })
    expect(text(bytes)).toContain('/Count 1')
  })
})

describe('wrap', () => {
  it('keeps each line within the width, splitting a word only when it must', () => {
    const lines = wrap('Pay the electricity bill for the workshop in March', 80)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(textWidth(line, 7.5)).toBeLessThanOrEqual(80)
    const long = wrap('Supercalifragilisticexpialidocious_reference_123456789', 60)
    for (const line of long) expect(textWidth(line, 7.5)).toBeLessThanOrEqual(60)
    expect(long.join('')).toBe('Supercalifragilisticexpialidocious_reference_123456789')
    expect(wrap('', 50)).toEqual([''])
  })
})

describe('cleanPhone', () => {
  it('makes one form for WhatsApp and SMS, and refuses what would open the wrong chat', () => {
    expect(cleanPhone('+372 5555 1234')).toEqual({ ok: true, phone: '+37255551234' })
    expect(cleanPhone('00372 (5555) 1234')).toEqual({ ok: true, phone: '+37255551234' })
    expect(cleanPhone('  ')).toEqual({ ok: true, phone: null })
    expect(cleanPhone('5555 1234')).toMatchObject({ ok: false })
    expect(cleanPhone('+37')).toMatchObject({ ok: false })
    expect(cleanPhone('+372 abc 1234')).toMatchObject({ ok: false })
    expect(cleanPhone('+1234567890123456')).toMatchObject({ ok: false })
  })
})
