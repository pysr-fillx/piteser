// Install this supervisor separately from the application it updates.
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isCommit, releaseStore } from './releases.mts'

const log = (message: string) => console.log(new Date().toISOString(), message)
function alive(child: ChildProcess | undefined): child is ChildProcess {
  return child?.pid !== undefined && child.exitCode === null && child.signalCode === null
}

export async function stop(child: ChildProcess | undefined) {
  if (!alive(child)) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8000)
  try {
    await exited
  } finally {
    clearTimeout(timeout)
  }
}

export async function ready(child: ChildProcess, timeoutMs = 60000, settleMs = 3000) {
  // Only a successful Slack Socket Mode hello causes the app to signal readiness.
  await new Promise<void>((resolve, reject) => {
    let settling: NodeJS.Timeout | undefined
    const timeout = setTimeout(fail, timeoutMs)
    function finish(error?: Error) {
      clearTimeout(timeout)
      clearTimeout(settling)
      child.off('error', fail)
      child.off('exit', fail)
      child.off('message', onMessage)
      if (error) reject(error)
      else resolve()
    }
    function fail() {
      finish(new Error('Listener failed to become ready'))
    }
    function onMessage(message: unknown) {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'ready' &&
        !settling
      ) {
        settling = setTimeout(finish, settleMs)
      }
    }
    child.once('error', fail)
    child.once('exit', fail)
    child.on('message', onMessage)
    if (!alive(child)) fail()
  })
}

interface Listener {
  stop(): Promise<void>
  start(sha: string, previous?: string): Promise<void>
}

export async function switchRelease(
  previous: string | undefined,
  next: string,
  listener: Listener,
) {
  // Never have two clients competing for a Slack event.
  await listener.stop()
  try {
    await listener.start(next, previous)
    return true
  } catch {
    await listener.stop()
    if (!previous) throw new Error('No working release available')
    await listener.start(previous)
    return false
  }
}

async function main() {
  process.umask(0o077)
  const uid = process.getuid?.()
  if (!uid) throw new Error('Use an unprivileged service account')
  const home = homedir()
  const root = join(home, '.local', 'share', 'piteser')
  const secrets = join(home, '.config', 'piteser', 'slack.env')
  const permissions = await stat(secrets)
  if (!permissions.isFile() || permissions.uid !== uid || permissions.mode & 0o077) {
    throw new Error('The Slack configuration must be private to the service account')
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const releases = releaseStore(root, secrets, log)
  const state = join(root, 'current.json')
  if (process.argv.includes('--prepare')) {
    const sha = await releases.latest()
    if (!(await releases.prepare(sha))) throw new Error('No approved release')
    log('Prepared ' + sha + ' and verified Slack credentials without starting a listener.')
    return
  }

  let child: ChildProcess | undefined
  let current: string | undefined
  let stopping = false
  const listener: Listener = {
    async stop() {
      const active = child
      child = undefined
      await stop(active)
    },
    async start(sha, previous) {
      if (stopping || child) throw new Error('Cannot start another listener')
      const cwd = releases.folder(sha)
      child = fork(join(cwd, 'src/main.js'), [], {
        cwd,
        env: {
          HOME: home,
          PATH: dirname(process.execPath) + ':/usr/bin:/bin',
          NODE_ENV: 'production',
        },
        execArgv: ['--env-file=' + secrets],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      const active = child
      await ready(active)
      if (!alive(active) || stopping) throw new Error('Listener stopped')
      active.once('exit', () => {
        if (active !== child || stopping) return
        log('Listener exited unexpectedly. Requesting a supervised restart.')
        process.exit(1)
      })
      const status = { sha, previous, pid: active.pid, connectedAt: new Date().toISOString() }
      await writeFile(state + '.new', JSON.stringify(status) + '\n', { mode: 0o600 })
      await rename(state + '.new', state)
      current = sha
      log('Socket Mode ready on ' + sha)
    },
  }
  const shutdown = async () => {
    if (stopping) return
    stopping = true
    await listener.stop()
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)

  // Restore the last working release before consulting GitHub, including at boot.
  const saved = await readFile(state, 'utf8').catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  })
  if (saved) {
    const status: unknown = JSON.parse(saved)
    if (!status || typeof status !== 'object' || !('sha' in status) || !isCommit(status.sha)) {
      throw new Error('Invalid current release')
    }
    const previous = 'previous' in status && isCommit(status.previous) ? status.previous : undefined
    await listener.start(status.sha, previous)
  }

  let blocked: string | undefined
  let lastNotice: string | undefined
  const notice = (message: string) => {
    if (message !== lastNotice) log(message)
    lastNotice = message
  }
  while (!stopping) {
    try {
      const sha = await releases.latest()
      if (sha !== current && sha !== blocked) {
        notice('Checking CI for ' + sha)
        if (await releases.prepare(sha)) {
          const previous = current
          if (await switchRelease(previous, sha, listener)) {
            blocked = undefined
            await releases.prune(previous ? [sha, previous] : [sha])
          } else {
            blocked = sha
            notice('Rolled back ' + sha + ' to ' + previous + '. Push a fix or restart to retry.')
          }
        }
      }
    } catch {
      if (!alive(child)) throw new Error('No active listener')
      notice('Release check or preparation failed. Keeping the current listener.')
    }
    await delay(120000)
  }
}

if (import.meta.main) {
  main().catch(() => {
    log('Service startup failed. Check the local configuration, network and release status.')
    process.exit(1)
  })
}
