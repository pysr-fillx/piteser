import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type Fixture = { origin: string; build: string; code: () => string }

export async function serve(
  { browserName }: { browserName: string },
  use: (app: Fixture) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-' + browserName + '-'))
  try {
    // A test can stage a new release without changing another browser's shell.
    const build = join(dir, 'dist')
    await cp(process.env.PITESER_TEST_BUILD ?? 'apps/web/dist', build, { recursive: true })
    const child = spawn(process.execPath, ['e2e/server.ts'], {
      env: { PITESER_TEST_DIR: dir, PITESER_TEST_PORT: '0', PITESER_TEST_BUILD: build },
    })
    try {
      const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) })
      const origin = String(line).trim()
      const code = () =>
        execFileSync(process.execPath, ['src/main.js', '--pair'], {
          env: { PITESER_DATA_DIR: dir },
          encoding: 'utf8',
        })
          .trim()
          .split('\n')
          .at(-1)!
      await use({ origin, build, code })
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit', { signal: AbortSignal.timeout(3000) })
        child.kill('SIGTERM')
        await stopped
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
