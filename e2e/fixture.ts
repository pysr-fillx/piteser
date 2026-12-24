import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type ServerOptions = {
  slack?: boolean
  codeo?: boolean
  scribe?: boolean
  channelFiles?: '1' | 'limited'
}

export type Fixture = {
  origin: string
  build: string
  code: () => string
  restart: (options: ServerOptions) => Promise<void>
}

export async function serve(
  { browserName }: { browserName: string },
  use: (app: Fixture) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-' + browserName + '-'))
  try {
    // A test can stage a new release without changing another browser's shell.
    const build = join(dir, 'dist')
    await cp(process.env.PITESER_TEST_BUILD ?? 'apps/web/dist', build, { recursive: true })
    const start = (
      port: string,
      { slack = false, codeo = true, scribe = false, channelFiles }: ServerOptions = {},
    ) =>
      spawn(process.execPath, ['e2e/server.ts'], {
        env: {
          PITESER_TEST_DIR: dir,
          PITESER_TEST_PORT: port,
          PITESER_TEST_BUILD: build,
          PITESER_TEST_SLACK: slack ? '1' : '0',
          PITESER_TEST_CODEO: codeo ? '1' : '0',
          PITESER_TEST_SCRIBE: scribe ? '1' : '0',
          PITESER_TEST_CHANNEL_FILES: channelFiles ?? '0',
        },
      })
    let child = start('0')
    const ready = async () => {
      const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) })
      return String(line).trim()
    }
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const stopped = once(child, 'exit', { signal: AbortSignal.timeout(3000) })
      child.kill('SIGTERM')
      await stopped
    }
    try {
      const origin = await ready()
      const restart: Fixture['restart'] = async (options) => {
        await stop()
        child = start(new URL(origin).port, options)
        await ready()
      }
      const code = () =>
        execFileSync(process.execPath, ['src/main.js', '--pair'], {
          env: { PITESER_DATA_DIR: dir },
          encoding: 'utf8',
        })
          .trim()
          .split('\n')
          .at(-1)!
      await use({ origin, build, code, restart })
    } finally {
      await stop()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
