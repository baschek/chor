/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * Content-Security-Policy als <meta>, nur im Produktionsbuild (der Dev-Server injiziert Inline-Skripte für HMR).
 * GitHub Pages setzt keine Header; alle Pages-Apps teilen die Herkunft baschek.github.io, die CSP ist die zweite Mauer:
 * keine fremden Skripte, keine externen Samples oder Schriften, Daten nur zu 'self' und zur TESS-Adresse (Tailscale, *.ts.net).
 *  - script-src: nur 'self'; Inline-Skripte (falls ein Plugin welche einfügt) werden beim Build per SHA-256 freigegeben.
 *  - style-src: nur 'self'. React setzt style={...} über das CSSOM (erlaubt), es gibt kein <style> und kein style="" im HTML.
 *  - img-src: 'self' (icon.svg); kein data:. Der Canvas der Notenansicht braucht keine Bildquelle.
 *  - font-src: 'self'. Archivo, Martian Mono und Bravura (Notenzeichen) kommen per @fontsource aus dem eigenen Build; assetsInlineLimit: 0
 *    verhindert, dass Vite Schriften als data:-URL einbettet (die CSP würde sie blockieren).
 *  - media-src 'none': die eigene Aufnahme wird per Web Audio dekodiert (IndexedDB), nie über ein Medienelement.
 *  - connect-src: 'self', https://*.ts.net (TESS, Adresse wird zur Laufzeit eingegeben) und zusätzlich der Ursprung von VITE_TESS_URL,
 *    falls beim Bauen gesetzt und nicht *.ts.net. Web Audio, Mikrofon (getUserMedia) und der Service Worker brauchen keine weitere Freigabe.
 *  - worker-src 'self': Workbox-Service-Worker (sw.js); es gibt keine eigenen Web Worker und keine Audio-Worklets (siehe src/audio/mic.ts).
 */
function cspMeta(extraConnect: string[]): Plugin {
  return {
    name: 'chor-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((c) => c.trim() !== '')
        const hashes = await Promise.all(inline.map(async (c) => {
          const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(c)))
          return `'sha256-${btoa(String.fromCharCode(...d))}'`
        }))
        const policy = [
          "default-src 'self'",
          ["script-src 'self'", ...hashes].join(' '),
          "style-src 'self'",
          "img-src 'self'",
          "font-src 'self'",
          ['connect-src', "'self'", 'https://*.ts.net', ...extraConnect].join(' '),
          "worker-src 'self'",
          "manifest-src 'self'",
          "media-src 'none'",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'self'",
        ].join('; ')
        return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' as const }]
      },
    },
  }
}

function tessOrigin(mode: string): string[] {
  const raw = loadEnv(mode, '.', 'VITE_').VITE_TESS_URL
  if (!raw) return []
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.hostname.endsWith('.ts.net') ? [u.origin] : []
  } catch { return [] }
}

export default defineConfig(({ mode }) => ({
  base: '/chor/',
  plugins: [
    react(),
    cspMeta(tessOrigin(mode)),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Chor',
        short_name: 'Chor',
        description: 'Chorstimme halten: Üben mit Mikrofon-Feedback',
        lang: 'de',
        display: 'standalone',
        background_color: '#F3F3EF',
        theme_color: '#F3F3EF',
        start_url: '/chor/',
        scope: '/chor/',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
        ],
      },
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png}', 'assets/*latin-*.woff2', 'assets/bravura-*.woff2'], navigateFallback: 'index.html' },
    }),
  ],
  build: { chunkSizeWarningLimit: 600, assetsInlineLimit: 0 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
}))
