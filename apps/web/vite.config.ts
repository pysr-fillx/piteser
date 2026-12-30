import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { domains } from '@piteser/core/operations'
import { defineConfig, transformWithOxc } from 'vite'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  build: {
    rolldownOptions: {
      onwarn(warning, emit) {
        // This is a client-only build. React Server Components directives in
        // browser dependencies have no effect here.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client'))
          return
        emit(warning)
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react-dom|react|scheduler)\// },
            { name: 'protocol', test: /node_modules\/(zod|@ag-ui)\// },
          ],
        },
      },
    },
  },
  plugins: [
    tailwindcss(),
    {
      name: 'piteser-offline-shell',
      apply: 'build',
      enforce: 'post',
      async generateBundle(_, bundle) {
        const worker = readFileSync('worker/service.ts', 'utf8')
        const assets = [
          '/',
          '/manifest.webmanifest',
          '/orb.svg',
          '/icon-192.png',
          '/icon-512.png',
          '/apple-touch-icon.png',
          ...Object.values(bundle)
            // Dashboard entry points are loaded on first visit. Installing
            // chat should not have to download every inspector.
            .filter(
              (file) =>
                file.fileName.startsWith('assets/') &&
                !(
                  file.type === 'chunk' &&
                  file.isDynamicEntry &&
                  domains.some((domain) => file.facadeModuleId?.includes('/apps/' + domain + '/'))
                ),
            )
            .map((file) => file.fileName)
            .sort()
            .map((key) => '/' + key),
        ]
        const version = createHash('sha256')
          .update(worker)
          .update(JSON.stringify(assets))
          .update(readFileSync('index.html'))
        for (const asset of assets.slice(1, 6)) version.update(readFileSync('public' + asset))
        const id = version.digest('hex').slice(0, 12)
        const html = bundle['index.html']
        if (
          !html ||
          html.type !== 'asset' ||
          typeof html.source !== 'string' ||
          !html.source.includes('__PITESER_BUILD__')
        )
          throw new Error('Missing PWA version marker')
        html.source = html.source.replace('__PITESER_BUILD__', id)
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source:
            'const assets = ' +
            JSON.stringify(assets) +
            ', cacheName = "piteser-' +
            id +
            '";\n' +
            (await transformWithOxc(worker, 'service.ts')).code,
        })
      },
    },
  ],
})
