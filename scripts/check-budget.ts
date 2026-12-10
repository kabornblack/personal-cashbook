// Fails the build when the first screen has got heavier than its budget, or has
// started to load what must wait. Run after `vite build`; prints what is in the
// bundle either way.
//
// "The initial Add path" is what the browser must download and run before the
// keypad can be tapped: the page, its stylesheet, and the scripts the page names
// plus everything those import by a plain `import`. Fonts are not counted: they
// load beside the scripts and cost no run time. Sizes are gzip, as sent.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

/**
 * Gzip bytes of page + stylesheet + scripts. Measured when this was set (slice
 * 9): 82.5 kB, down from 152.8 kB when everything was one script. React and
 * react-dom are about three quarters of what is left. The margin (3%) is for
 * ordinary changes to the Add screen, not for a new dependency: raise it
 * deliberately, in a pull request that says why.
 */
// 85_000 to 85_200 on purpose: the first-launch copy (slice 15, BB), about 0.1 kB.
export const BUDGET_BYTES = 85_200

/** Never in the first load: they wait until the keypad can be tapped. */
const LATER = [
  ['@supabase/', 'supabase-js'],
  ['@tanstack/', 'TanStack Query'],
  ['/src/App.tsx', 'sign-in and session'],
  ['/src/Shell.tsx', 'the signed-in app'],
  ['/src/SignIn.tsx', 'sign-in'],
  ['/src/screens/Home.tsx', 'Home'],
  ['/src/screens/Settings.tsx', 'Settings'],
  ['/src/useRecordEntry.ts', 'the sender'],
  ['/src/lib/supabase.ts', 'the database client'],
] as const

interface Chunk {
  file: string
  entry: boolean
  imports: string[]
  dynamicImports: string[]
  bytes: number
  gzip: number
  modules: Record<string, number>
}

const dist = process.argv[2] ?? 'dist'
const read = (file: string) => readFileSync(`${dist}/${file}`)
const gzip = (file: string) => gzipSync(read(file)).length
const kb = (n: number) => `${(n / 1000).toFixed(1)} kB`.padStart(9)

const chunks = JSON.parse(read('.vite/composition.json').toString()) as Chunk[]
const byFile = new Map(chunks.map((c) => [c.file, c]))
const html = read('index.html').toString()

const named = (pattern: RegExp) => [...html.matchAll(pattern)].map((m) => m[1]!.replace(/^\//, ''))
const scripts = named(/<script[^>]*\ssrc="([^"]+)"/g)
const preloads = named(/<link[^>]*rel="modulepreload"[^>]*\shref="([^"]+)"/g)
const styles = named(/<link[^>]*rel="stylesheet"[^>]*\shref="([^"]+)"/g)

// Everything a plain import reaches from what the page names.
const initial = new Set<string>()
const reach = (file: string) => {
  const chunk = byFile.get(file)
  if (!chunk || initial.has(file)) return
  initial.add(file)
  chunk.imports.forEach(reach)
}
;[...scripts, ...preloads].forEach(reach)

const parts = [
  ['page', gzip('index.html')],
  ...styles.map((s) => [s, gzip(s)] as const),
  ...scripts.filter((s) => !byFile.has(s)).map((s) => [s, gzip(s)] as const),
  ...[...initial].map((f) => [f, byFile.get(f)!.gzip] as const),
] as const
const total = parts.reduce((sum, [, n]) => sum + n, 0)

const owner = (id: string) =>
  id.replaceAll('\\', '/').match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1] ?? 'this app'

function composition(files: Iterable<string>) {
  const sizes = new Map<string, number>()
  for (const file of files) {
    for (const [id, n] of Object.entries(byFile.get(file)!.modules)) {
      sizes.set(owner(id), (sizes.get(owner(id)) ?? 0) + n)
    }
  }
  return [...sizes].sort((a, b) => b[1] - a[1])
}

console.log('Initial Add path, gzip as sent:')
for (const [file, n] of parts) console.log(`  ${kb(n)}  ${file}`)
console.log(`  ${kb(total)}  total, budget ${kb(BUDGET_BYTES)}\n`)

console.log('In the initial scripts (source bytes, before minifying):')
for (const [name, n] of composition(initial)) console.log(`  ${kb(n)}  ${name}`)

const later = chunks.filter((c) => !initial.has(c.file))
console.log('\nLoaded afterwards:')
for (const c of later) console.log(`  ${kb(c.gzip)} gzip  ${c.file}`)
for (const [name, n] of composition(later.map((c) => c.file)).slice(0, 8)) {
  console.log(`  ${kb(n)}  ${name}`)
}

const problems: string[] = []
if (total > BUDGET_BYTES) {
  problems.push(`The initial Add path is ${total} bytes gzip, over its budget of ${BUDGET_BYTES}.`)
}
const modules = [...initial].flatMap((f) => Object.keys(byFile.get(f)!.modules))
for (const [needle, what] of LATER) {
  const found = modules.find((id) => id.replaceAll('\\', '/').includes(needle))
  if (found) problems.push(`${what} is in the initial scripts (${found}). It must load afterwards.`)
}
if (initial.size === 0) problems.push('Found no scripts in index.html: is the build in dist?')

if (problems.length > 0) {
  console.error(`\n${problems.join('\n')}`)
  process.exit(1)
}
console.log('\nWithin budget.')
