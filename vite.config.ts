import { execSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { themes, tokensCss } from './src/design/tokens.ts'

// The token values reach the page from tokens.ts, so no colour is written twice.
const designTokens = (): Plugin => ({
  name: 'design-tokens',
  transformIndexHtml: () => [
    { tag: 'style', children: tokensCss(), injectTo: 'head' },
    { tag: 'meta', attrs: { name: 'theme-color', content: themes.light.ground }, injectTo: 'head' },
  ],
})

// Records what went into every script, for scripts/check-budget.ts. Not part of
// the app: it is written beside the build, and nothing refers to it.
const composition = (): Plugin => ({
  name: 'composition',
  apply: 'build',
  generateBundle(_, bundle) {
    const chunks = Object.values(bundle).flatMap((item) =>
      item.type === 'chunk'
        ? [
            {
              file: item.fileName,
              entry: item.isEntry,
              imports: item.imports,
              dynamicImports: item.dynamicImports,
              bytes: Buffer.byteLength(item.code),
              gzip: gzipSync(item.code).length,
              modules: Object.fromEntries(
                Object.entries(item.modules).map(([id, m]) => [id, m.renderedLength]),
              ),
            },
          ]
        : [],
    )
    this.emitFile({
      type: 'asset',
      fileName: '.vite/composition.json',
      source: JSON.stringify(chunks, null, 1),
    })
  },
})

/** The commit being built: given by CI, else asked of git. */
function commit(): string {
  const given = process.env.VITE_BUILD_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA
  if (given) return given.slice(0, 7)
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return 'unknown'
  }
}

const build = { sha: commit(), builtAt: new Date().toISOString() }

// The same facts where they can be read without signing in. Not precached, so it
// always says what the server is serving.
const versionFile = (): Plugin => ({
  name: 'version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(build) })
  },
})

export default defineConfig({
  define: { __BUILD__: JSON.stringify(build) },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  plugins: [
    designTokens(),
    composition(),
    versionFile(),
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png'],
      manifest: {
        name: 'Cashbook',
        short_name: 'Cashbook',
        description: 'Personal ledger and cash book',
        start_url: '/',
        display: 'standalone',
        background_color: themes.light.ground,
        theme_color: themes.light.ground,
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Long-press on the home-screen icon. Android and desktop; iOS ignores it.
        shortcuts: [
          {
            name: 'Add entry',
            url: '/#/add',
            icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      // App shell only. No runtime caching of Supabase calls and no offline writes.
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,webmanifest,woff2}'],
        navigateFallback: '/index.html',
      },
    }),
  ],
})
