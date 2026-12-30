import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Store } from '@piteser/agent'
import { Sessions } from '../apps/bot/src/http/sessions.ts'

type ServerOptions = {
  operations?: boolean | 'replies'
  slack?: boolean
  mentions?: boolean
  decisions?: boolean
  monitoring?: boolean
  autoBoard?: boolean
  specialists?: boolean
  codeo?: boolean
  scribe?: boolean
  channelFiles?: '1' | 'limited' | 'followup'
  pastChats?: 'sample' | 'many'
}

export type Fixture = {
  origin: string
  build: string
  code: () => string
  restart: (options: ServerOptions) => Promise<void>
}

// Start with the test's channel configuration so the web listener and the
// Slack fixture can each get a free port. Reserve restart for in-test changes
// where a paired browser must return to the same origin.
export function serveWith(initial: ServerOptions) {
  return ({ browserName }: { browserName: string }, use: (app: Fixture) => Promise<void>) =>
    runFixture(browserName, use, initial)
}

export const serve = serveWith({})

async function runFixture(
  browserName: string,
  use: (app: Fixture) => Promise<void>,
  initial: ServerOptions,
) {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-' + browserName + '-'))
  try {
    // A test can stage a new release without changing another browser's shell.
    const build = join(dir, 'dist')
    await cp(process.env.PITESER_TEST_BUILD ?? 'apps/web/dist', build, { recursive: true })
    const start = (
      port: string,
      {
        slack = false,
        operations = false,
        mentions = false,
        decisions = false,
        monitoring = false,
        autoBoard = false,
        specialists = false,
        codeo = true,
        scribe = false,
        channelFiles,
        pastChats,
      }: ServerOptions = {},
    ) =>
      spawn(process.execPath, ['e2e/server.ts'], {
        env: {
          // Reuse compiled modules within the CI job. Each process still owns
          // a fresh database, build directory, listener and provider fixtures.
          NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
          PITESER_TEST_DIR: dir,
          PITESER_TEST_PORT: port,
          PITESER_TEST_BUILD: build,
          PITESER_TEST_OPERATIONS: operations === 'replies' ? 'replies' : operations ? '1' : '0',
          PITESER_TEST_SPECIALISTS: specialists ? '1' : '0',
          PITESER_TEST_MENTIONS: mentions ? '1' : '0',
          PITESER_TEST_DECISIONS: decisions ? '1' : '0',
          PITESER_TEST_MONITORING: monitoring ? '1' : '0',
          PITESER_TEST_AUTO_BOARD: autoBoard ? '1' : '0',
          PITESER_TEST_SLACK: slack || mentions ? '1' : '0',
          PITESER_TEST_CODEO: codeo ? '1' : '0',
          PITESER_TEST_SCRIBE: scribe ? '1' : '0',
          PITESER_TEST_CHANNEL_FILES: channelFiles ?? '0',
          PITESER_TEST_PAST_CHATS: pastChats ?? '',
        },
      })
    let child = start('0', initial)
    let started = false
    const running = () =>
      child.pid !== undefined && child.exitCode === null && child.signalCode === null
    const status = () => child.signalCode ?? 'code ' + child.exitCode
    const forceStop = async () => {
      if (!running()) return
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(2000) })
      child.kill('SIGKILL')
      await exited.catch((cause) => {
        throw new Error('PWA fixture did not exit within 2s of SIGKILL.', { cause })
      })
    }
    const ready = async () => {
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-2048)
      })
      const lines = createInterface({ input: child.stdout })
      const done = new AbortController()
      const signal = AbortSignal.any([done.signal, AbortSignal.timeout(15000)])
      try {
        const [origin] = await Promise.race([
          once(lines, 'line', { signal }),
          once(child, 'close', { signal }).then(() => {
            throw new Error('server exited before readiness with ' + status())
          }),
        ])
        if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
          throw new Error('server reported an invalid origin')
        started = true
        return origin
      } catch (cause) {
        const reason = signal.aborted
          ? 'timed out after 15s'
          : cause instanceof Error
            ? cause.message
            : String(cause)
        await forceStop()
        throw new Error(('PWA fixture startup ' + reason + '\n' + stderr).trim(), { cause })
      } finally {
        done.abort()
        lines.close()
      }
    }
    const stop = async () => {
      if (!started) return
      started = false
      if (!running()) throw new Error('PWA fixture exited unexpectedly with ' + status())
      const signal = AbortSignal.timeout(6000)
      const stopped = once(child, 'exit', { signal })
      child.kill('SIGTERM')
      await stopped.catch(async (cause) => {
        await forceStop()
        const failure = signal.aborted ? 'timed out 6s' : 'failed'
        throw new Error('PWA fixture shutdown ' + failure + ' after SIGTERM.', { cause })
      })
      if (child.exitCode !== 0) throw new Error('PWA fixture shutdown exited with ' + status())
    }
    try {
      const origin = await ready()
      const restart: Fixture['restart'] = async (options) => {
        await stop()
        child = start(new URL(origin).port, options)
        await ready()
      }
      // Use the CLI's real pairing path without booting another Node process
      // for every device. The production-only combined test exercises the CLI.
      const code = () => {
        const store = new Store(dir)
        try {
          return new Sessions(store).issue()
        } finally {
          store.close()
        }
      }
      await use({ origin, build, code, restart })
    } finally {
      await stop()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
