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

export default defineConfig({
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  plugins: [
    designTokens(),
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
