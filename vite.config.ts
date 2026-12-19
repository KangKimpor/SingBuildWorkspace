import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const buildVersion = `${(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || 'build').slice(0, 12)}-${Date.now().toString(36)}`

function versionManifestPlugin(version: string): Plugin {
  const payload = JSON.stringify({ version })
  return {
    name: 'app-version-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: payload })
    },
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
        res.end(payload)
      })
    },
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  plugins: [
    react(),
    versionManifestPlugin(buildVersion),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['brand/favicon.svg', 'brand/apple-touch-icon.png'],
      manifest: {
        name: 'SingBuild Workspace',
        short_name: 'SingBuild',
        description: 'Pages and tasks in one workspace.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone'],
        theme_color: '#ffffff',
        background_color: '#ffffff',
        icons: [
          { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/brand/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          { name: 'Workspace', short_name: 'Workspace', url: '/' },
        ],
      },
      workbox: {
        clientsClaim: true,
        // Never precache HTML or version.json so every refresh/open fetches the newest entry document from the network.
        // Heavy on-demand chunks (PageEditor/BlockNote/emoji data, XLSX exports, Kanban board, QuickAdd, Design, unused brand assets)
        // stay network-fetched on demand rather than inflating post-paint SW precache bandwidth.
        // Leave out whole chunk families only: a precached chunk whose static import is left out cannot load
        // offline. scripts/check-budgets.mjs fails the build on that, and on chunks only left-out chunks load.
        globPatterns: ['**/*.{js,css,svg,png,webmanifest,woff2}'],
        globIgnores: [
          '**/index.html',
          '**/version.json',
          '**/ExportWorkbook*',
          '**/workbookExport*',
          // The Site tracker's export sheet: it imports workbookExport, so it only works online anyway.
          '**/SiteExportDialog*',
          '**/Design*',
          '**/ProjectBoard*',
          '**/QuickAdd*',
          '**/task-rules*',
          '**/PageEditor*',
          '**/bn-emoji-*',
          // BlockNote 0.58's emoji picker data, loaded only by PageEditor.
          '**/emoji-data-*',
          '**/native-*',
          '**/module-*',
          '**/brand/logo.{png,svg}',
        ],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    target: 'es2022',
    cssMinify: true,
    manifest: true,
    rollupOptions: {
      output: {
        // BlockNote 0.58 splits its emoji search data into one chunk per language (22 chunks, about 3 MB)
        // and loads only the active one. A fixed prefix lets the PWA leave them out of the precache.
        chunkFileNames: (chunk) =>
          chunk.facadeModuleId && /[\\/]@blocknote[\\/]core[\\/]dist[\\/][a-z]{2}(?:-[a-z]+)?-[\w-]{8}\.js$/i.test(chunk.facadeModuleId)
            ? 'assets/bn-emoji-[name]-[hash].js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/**/*.d.ts', 'src/**/*Seed.ts', 'src/**/fixtures.ts'],
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
    },
  },
})
