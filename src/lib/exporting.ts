/**
 * The year's entries as a CSV and a PDF, for the owner and their accountant. Both
 * carry every numbered entry of the year, nothing filtered: the number, the date,
 * the source document reference, the accounts and amount, and the description,
 * with cancelled and replaced entries marked rather than removed.
 *
 * They are not called a päevaraamat: nobody has reviewed a sample of them with an
 * accountant yet, and they are not a filing or an annual report.
 */
import type { ExportRow } from './history.ts'
import { toDecimalString } from './ledger/money.ts'
import { buildPdf, type PdfPage, type PdfText, textWidth } from './pdf.ts'

export const CSV_COLUMNS = [
  'Entry number',
  'Date',
  'Source document',
  'Description',
  'What happened',
  'Person',
  'Debit account',
  'Credit account',
  'Amount',
  'Currency',
  'Effect on net',
  'Note',
  'Status',
  'Recorded at',
] as const

/** A spreadsheet runs a cell that starts with one of these as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/

function cell(value: string, text = true): string {
  const safe = text && FORMULA_START.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function csvOf(rows: readonly ExportRow[]): string {
  const lines: string[] = [CSV_COLUMNS.join(',')]
  for (const r of rows) {
    lines.push(
      [
        cell(String(r.number), false),
        cell(r.date, false),
        cell(r.sourceDocRef),
        cell(r.description),
        cell(r.kind),
        cell(r.person),
        cell(r.debitAccount),
        cell(r.creditAccount),
        cell(toDecimalString(r.amountMinor, r.currency), false),
        cell(r.currency, false),
        // Blank when the entry does not count towards the year's net.
        cell(r.netEffectMinor === 0n ? '' : toDecimalString(r.netEffectMinor, r.currency), false),
        cell(r.note),
        cell(r.status),
        cell(r.recordedAt, false),
      ].join(','),
    )
  }
  // A byte-order mark, so a spreadsheet reads the accents as UTF-8.
  return `﻿${lines.join('\r\n')}\r\n`
}

export interface ExportMeta {
  bookName: string
  year: number
  /** 'YYYY-MM-DD' */
  generatedOn: string
  totals: Array<{
    currency: string
    incomeMinor: bigint
    expenseMinor: bigint
    netMinor: bigint
    priorPeriodIncomeMinor: bigint
    priorPeriodExpenseMinor: bigint
    priorPeriodNetMinor: bigint
  }>
}

const money = (minor: bigint, currency: string) => `${currency} ${toDecimalString(minor, currency)}`

/** The closing figures in words, one line per currency. Also used on the Year screen. */
export function closingLines(totals: ExportMeta['totals']): string[] {
  return totals.flatMap((t) => {
    const lines = [
      `Money in ${money(t.incomeMinor, t.currency)}, money out ${money(t.expenseMinor, t.currency)}, net ${money(t.netMinor, t.currency)}`,
    ]
    const prior = t.priorPeriodIncomeMinor !== 0n || t.priorPeriodExpenseMinor !== 0n
    lines.push(
      prior
        ? `Includes prior-year adjustments: in ${money(t.priorPeriodIncomeMinor, t.currency)}, out ${money(t.priorPeriodExpenseMinor, t.currency)}, net ${money(t.priorPeriodNetMinor, t.currency)}`
        : 'No prior-year adjustments are included',
    )
    return lines
  })
}

const PAGE = { width: 842, height: 595 }
const MARGIN = 36
const SIZE = 7.5
const LEAD = 9.5
const COLUMNS: ReadonlyArray<{ title: string; w: number; right?: boolean }> = [
  { title: 'No', w: 26, right: true },
  { title: 'Date', w: 52 },
  { title: 'Source document', w: 84 },
  { title: 'Description', w: 170 },
  { title: 'Debit', w: 84 },
  { title: 'Credit', w: 84 },
  { title: 'Amount', w: 66, right: true },
  { title: 'What happened / status', w: 204 },
]
const GAP = 4

/** Breaks text into lines no wider than `width`, splitting a word only if it must. */
export function wrap(text: string, width: number, size = SIZE): string[] {
  const lines: string[] = []
  let line = ''
  const push = () => {
    lines.push(line)
    line = ''
  }
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word
    while (textWidth(rest, size) > width) {
      // The longest piece that fits.
      let cut = rest.length
      while (cut > 1 && textWidth(rest.slice(0, cut), size) > width) cut--
      if (line) push()
      line = rest.slice(0, cut)
      push()
      rest = rest.slice(cut)
    }
    const next = line ? `${line} ${rest}` : rest
    if (textWidth(next, size) > width) {
      push()
      line = rest
    } else line = next
  }
  if (line || lines.length === 0) push()
  return lines
}

export function pdfOf(rows: readonly ExportRow[], meta: ExportMeta): Uint8Array<ArrayBuffer> {
  const pages: PdfPage[] = []
  let page: PdfPage = { texts: [], lines: [] }
  let y = PAGE.height - MARGIN

  const text = (x: number, size: number, value: string, bold = false) =>
    page.texts.push({ x, y, size, text: value, bold } satisfies PdfText)
  const xs: number[] = []
  let x = MARGIN
  for (const c of COLUMNS) {
    xs.push(x)
    x += c.w + GAP
  }
  const right = MARGIN + COLUMNS.reduce((n, c) => n + c.w + GAP, -GAP)

  function header() {
    COLUMNS.forEach((c, i) => {
      const at = c.right ? xs[i]! + c.w - textWidth(c.title, SIZE) : xs[i]!
      text(at, SIZE, c.title, true)
    })
    y -= 3
    page.lines!.push({ x1: MARGIN, y1: y, x2: right, y2: y })
    y -= LEAD
  }
  function newPage() {
    pages.push(page)
    page = { texts: [], lines: [] }
    y = PAGE.height - MARGIN
    header()
  }

  text(MARGIN, 15, `Cash book entries, ${meta.year}`, true)
  y -= 14
  text(MARGIN, 9, `${meta.bookName}. Prepared ${meta.generatedOn}.`)
  y -= 14
  for (const line of closingLines(meta.totals)) {
    text(MARGIN, 9, line, line.startsWith('Money in'))
    y -= 12
  }
  y -= 2
  const notice =
    'Cash basis: each entry counts on its own date. Every numbered entry is listed, including opening balances, write-offs, and entries that were cancelled or replaced. This is the owner\'s own record. It has not been reviewed by an accountant, and it is not a tax filing or an annual report.'
  for (const line of wrap(notice, right - MARGIN, 7.5)) {
    text(MARGIN, 7.5, line)
    y -= LEAD
  }
  y -= 6
  header()

  if (rows.length === 0) text(MARGIN, 9, `No entries are dated in ${meta.year}.`)
  for (const r of rows) {
    const cells = [
      [String(r.number)],
      [r.date],
      wrap(r.sourceDocRef, COLUMNS[2]!.w),
      [...wrap(r.description, COLUMNS[3]!.w), ...(r.note ? wrap(`Note: ${r.note}`, COLUMNS[3]!.w) : [])],
      wrap(r.debitAccount, COLUMNS[4]!.w),
      wrap(r.creditAccount, COLUMNS[5]!.w),
      [toDecimalString(r.amountMinor, r.currency)],
      wrap([r.kind, r.status].filter(Boolean).join('. '), COLUMNS[7]!.w),
    ]
    const height = Math.max(...cells.map((c) => c.length)) * LEAD
    if (y - height < MARGIN + 18) newPage()
    const top = y
    cells.forEach((lines, i) => {
      lines.forEach((line, n) => {
        y = top - n * LEAD
        const c = COLUMNS[i]!
        text(c.right ? xs[i]! + c.w - textWidth(line, SIZE) : xs[i]!, SIZE, line)
      })
    })
    y = top - height - 2
  }
  pages.push(page)

  // Page numbers, now that the count is known.
  pages.forEach((p, i) => {
    p.texts.push({
      x: MARGIN,
      y: MARGIN - 14,
      size: 7.5,
      text: `Page ${i + 1} of ${pages.length}. ${rows.length} entries.`,
    })
  })
  return buildPdf(pages, PAGE, { title: `Cash book entries, ${meta.year}` })
}
