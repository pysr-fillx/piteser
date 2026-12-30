import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { consoleRoot, domains } from '@piteser/core/operations'

// Independent HTML entry points, one shared set of immutable assets. These pages
// deliberately stay out of the chat PWA's offline manifest and cache.
const apps = resolve(import.meta.dirname, '../../apps')
export default defineConfig({
  root: apps,
  base: consoleRoot + '/',
  publicDir: false,
  plugins: [tailwindcss()],
  build: {
    outDir: resolve(apps, 'web/dist/console'),
    emptyOutDir: true,
    rolldownOptions: {
      input: domains.map((domain) => resolve(apps, domain, 'index.html')),
      onwarn(warning, emit) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client'))
          return
        emit(warning)
      },
    },
  },
})
