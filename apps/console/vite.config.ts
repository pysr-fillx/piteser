import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { consoleRoot } from '@piteser/core/operations'

// Build after chat so the console stays outside the PWA's offline manifest.
export default defineConfig({
  base: consoleRoot + '/',
  publicDir: false,
  plugins: [tailwindcss()],
  build: {
    outDir: resolve(import.meta.dirname, '../web/dist/console'),
    emptyOutDir: true,
    rolldownOptions: {
      // Cache the runtime across page edits and avoid fetching a script for each shared icon.
      output: {
        codeSplitting: {
          groups: [
            { name: 'runtime', test: /node_modules\/(react-dom|react|scheduler|@tanstack|zod)\// },
            { name: 'icons', test: /node_modules\/lucide-react\// },
          ],
        },
      },
      onwarn(warning, emit) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client'))
          return
        emit(warning)
      },
    },
  },
})
