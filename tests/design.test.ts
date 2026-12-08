// The design rules that a reviewer's eye would otherwise have to enforce.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { textPairs, themes, tokensCss } from '../src/design/tokens.ts'

const TOKENS = 'src/design/tokens.ts'

const files = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`
    return entry.isDirectory() ? files(path) : [path]
  })

const source = [
  ...files('src'),
  ...files('tests'),
  ...files('scripts'),
  'index.html',
  'vite.config.ts',
  'vitest.config.ts',
].filter((path) => /\.(ts|tsx|css|html)$/.test(path))

/** A colour written out: a hex of 3, 4, 6 or 8 digits, or a colour function. */
const RAW_COLOUR =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\(/i

describe('colours', () => {
  it('recognises a raw colour when it sees one', () => {
    const hash = '#'
    for (const bad of [`${hash}4E6350`, `text-[${hash}fff]`, `rgb${'('}0 0 0)`]) {
      expect(bad).toMatch(RAW_COLOUR)
    }
    for (const fine of [`href="${hash}/add"`, `entry ${hash}12 of 40`, `${hash}root`]) {
      expect(fine).not.toMatch(RAW_COLOUR)
    }
  })

  it('are written only in the token file', () => {
    expect(source.length).toBeGreaterThan(20)
    const offenders = source
      .filter((path) => path !== TOKENS)
      .flatMap((path) =>
        readFileSync(path, 'utf8')
          .split('\n')
          .flatMap((line, i) => (RAW_COLOUR.test(line) ? [`${path}:${i + 1}`] : [])),
      )
    expect(offenders).toEqual([])
  })

  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }

  it.each(textPairs)('%s on %s reads at 4.5:1 or better', (text, background) => {
    const [high, low] = [text, background]
      .map((name) => luminance(themes.light[name]))
      .sort((a, b) => b - a)
    expect((high! + 0.05) / (low! + 0.05)).toBeGreaterThanOrEqual(4.5)
  })

  it('never sets text in the faint tone', () => {
    const users = source
      .filter((path) => path.startsWith('src/'))
      .filter((path) => /text-faint|color:\s*var\(--faint\)/.test(readFileSync(path, 'utf8')))
    expect(users).toEqual([])
  })

  it('reach CSS as custom properties that index.css maps to Tailwind names', () => {
    const css = tokensCss()
    const mapping = readFileSync('src/index.css', 'utf8')
    for (const [name, value] of Object.entries(themes.light)) {
      expect(css).toContain(`--${name}:${value}`)
      expect(mapping).toContain(`--color-${name}: var(--${name});`)
    }
  })

  it('are all recorded in CLAUDE.md', () => {
    const record = readFileSync('CLAUDE.md', 'utf8')
    for (const [name, value] of Object.entries(themes.light)) {
      expect(record).toMatch(new RegExp(`${name}\\s+${value}`))
    }
  })
})

describe('fonts', () => {
  const css = readFileSync('src/design/fonts.css', 'utf8')
  const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((match) => match[1]!)

  it('are files we ship, not a font service', () => {
    expect(urls.length).toBe(13)
    for (const url of urls) expect(existsSync(join(dirname('src/design/fonts.css'), url))).toBe(true)
    expect(css).not.toMatch(/https?:/)
  })

  it('are cached by the service worker', () => {
    expect(readFileSync('vite.config.ts', 'utf8')).toMatch(/globPatterns:.*woff2/)
  })
})
