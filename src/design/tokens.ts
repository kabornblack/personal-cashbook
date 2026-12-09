/**
 * The design tokens, and the only place a colour is written. vite.config.ts
 * turns them into CSS custom properties in index.html and into the manifest
 * colours; src/index.css maps Tailwind names onto those properties.
 * A dark theme later is one more entry in `themes`.
 */
const light = {
  ground: '#F2F0E6', // app background
  surface: '#FBFAF4', // cards
  tint: '#DDE5D6', // quiet highlight blocks
  line: '#D8D6C6', // borders and dividers
  primary: '#4E6350', // primary buttons, active states
  deep: '#2F4234', // pressed, strong headings on tint
  positive: '#3F6B4A', // money owed TO the user
  negative: '#A8572F', // money the user owes (clay, deliberately not red); never on tint
  negativeOnTint: '#8A4624', // the same clay, dark enough to read on tint
  ink: '#22291F', // body text
  muted: '#55604F', // secondary text
  faint: '#677060', // metadata; on ground and surface only
}

export type ColorToken = keyof typeof light
export const themes: { light: Record<ColorToken, string> } = { light }

/** Pixels. */
export const radius = { card: 16, control: 12 } as const
export const screenPadding = 21

export const fonts = {
  display: "'Fraunces', Georgia, serif", // 500/600: balances and screen headings
  body: "'Inter', system-ui, sans-serif", // 400/500/600: everything else
} as const

/**
 * Every text colour / background combination the app may use. tests/design.test.ts
 * holds each to 4.5:1. Left out because they fail it: `faint` on `tint`, and
 * `negative` on `tint`.
 */
export const textPairs: ReadonlyArray<readonly [ColorToken, ColorToken]> = [
  ['ink', 'ground'], ['ink', 'surface'], ['ink', 'tint'],
  ['muted', 'ground'], ['muted', 'surface'], ['muted', 'tint'],
  ['deep', 'ground'], ['deep', 'surface'], ['deep', 'tint'],
  ['primary', 'ground'], ['primary', 'surface'], ['primary', 'tint'],
  ['positive', 'ground'], ['positive', 'surface'], ['positive', 'tint'],
  ['negative', 'ground'], ['negative', 'surface'],
  ['negativeOnTint', 'tint'],
  ['faint', 'ground'], ['faint', 'surface'],
  ['surface', 'primary'], ['surface', 'deep'],
]

export function tokensCss(): string {
  const block = (vars: Array<[string, string]>) =>
    vars.map(([name, value]) => `--${name}:${value}`).join(';')
  return `:root{color-scheme:light;${block([
    ...Object.entries(themes.light),
    ['r-card', `${radius.card}px`],
    ['r-control', `${radius.control}px`],
    ['screen', `${screenPadding}px`],
    ['display', fonts.display],
    ['body', fonts.body],
  ])}}`
}
