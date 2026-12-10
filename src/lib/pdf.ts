/**
 * A very small PDF writer: text on pages, in the two standard fonts every reader
 * has, so nothing is embedded and no library is needed. Streams are left
 * uncompressed on purpose: the file stays small enough for a year of entries and
 * can be checked by reading it.
 */

export interface PdfText {
  x: number
  /** From the bottom of the page. */
  y: number
  size: number
  text: string
  bold?: boolean
}

export interface PdfLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface PdfPage {
  texts: PdfText[]
  lines?: PdfLine[]
}

// Unicode characters outside Latin-1 that Windows-1252 (the "WinAnsi" encoding of
// the standard fonts) still has.
const WIN_ANSI: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86,
  0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c,
  0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
}

/** The text as PDF string bytes (one character per byte), escaped. */
export function pdfString(text: string): string {
  let out = ''
  for (const char of text) {
    const code = char.codePointAt(0)!
    const byte =
      code >= 0x20 && code < 0x7f
        ? code
        : code >= 0xa0 && code <= 0xff
          ? code
          : (WIN_ANSI[code] ?? 0x3f)
    const c = String.fromCharCode(byte)
    out += c === '(' || c === ')' || c === '\\' ? `\\${c}` : c
  }
  return out
}

/** Roughly how wide Helvetica sets `text` at `size`, a little on the wide side. */
export function textWidth(text: string, size: number): number {
  let em = 0
  for (const char of text) {
    em += /[0-9€]/.test(char)
      ? 0.556
      : char === ' '
        ? 0.278
        : /[.,:;'|!]/.test(char)
          ? 0.28
          : char === '-'
            ? 0.333
            : char === '+'
              ? 0.584
              : /[A-Z]/.test(char)
                ? 0.69
                : /[mwMW]/.test(char)
                  ? 0.83
                  : 0.56
  }
  return em * size
}

const num = (n: number) => (Math.round(n * 100) / 100).toString()

export function buildPdf(
  pages: readonly PdfPage[],
  size: { width: number; height: number },
  info: { title: string },
): Uint8Array<ArrayBuffer> {
  const objects: string[] = []
  const add = (body: string) => objects.push(body) // object number = index + 1

  // 1 catalog, 2 page tree, 3 regular, 4 bold, 5 info; then a page and its content.
  const pageNumbers = pages.map((_, i) => 6 + i * 2)
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add(
    `<< /Type /Pages /Kids [${pageNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  )
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  add(`<< /Title (${pdfString(info.title)}) /Producer (Cashbook) >>`)
  for (const [i, page] of pages.entries()) {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.width} ${size.height}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageNumbers[i]! + 1} 0 R >>`,
    )
    let content = '0.5 w 0.6 0.6 0.55 RG\n'
    for (const l of page.lines ?? []) {
      content += `${num(l.x1)} ${num(l.y1)} m ${num(l.x2)} ${num(l.y2)} l S\n`
    }
    for (const t of page.texts) {
      content += `BT /${t.bold ? 'F2' : 'F1'} ${num(t.size)} Tf ${num(t.x)} ${num(t.y)} Td (${pdfString(t.text)}) Tj ET\n`
    }
    add(`<< /Length ${content.length} >>\nstream\n${content}endstream`)
  }

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [i, body] of objects.entries()) {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  // One character per byte: everything above is ASCII or a single WinAnsi byte.
  return Uint8Array.from(out, (c) => c.charCodeAt(0))
}
