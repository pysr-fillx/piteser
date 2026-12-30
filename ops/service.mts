// Install this supervisor separately from the application it updates.
import { fork, spawn, type ChildProcess } from 'node:child_process'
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
  // The listener signals readiness after all configured sources have connected.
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
  // Never have two listeners competing for the same deliveries.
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

const idleMs = 45_000
const retryMs = 120_000
const notApproved = 2

// launchd schedules the listener as a background daemon. Give just the
// short-lived preflight the same scheduling as an interactive --prepare.
// The worker has no IPC channel to the listener and exits before switching.
async function prepareRelease(sha: string) {
  const worker = spawn(
    '/usr/sbin/taskpolicy',
    ['-a', process.execPath, import.meta.filename, '--prepare', sha],
    {
      env: { HOME: homedir(), PATH: dirname(process.execPath) + ':/usr/bin:/bin' },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  )
  const [code] = await once(worker, 'exit')
  if (code === notApproved) return false
  if (code !== 0) throw new Error('Release preparation failed')
  return true
}

// Looking up the branch tip uses Git. Only prepare() calls the public Actions
// API. Check a fresh push more often while it is likely to finish, then fall
// back to the original interval. Bound API calls even under repeated pushes.
export function releasePoller(
  releases: Pick<ReturnType<typeof releaseStore>, 'latest' | 'prepare' | 'prune'>,
  listener: Listener,
  current: () => string | undefined,
  report: (message: string) => void,
) {
  let pending: { sha: string; since: number } | undefined
  let blocked: string | undefined
  const attempts: number[] = []
  return async () => {
    const sha = await releases.latest()
    const previous = current()
    if (sha === previous || sha === blocked) {
      pending = undefined
      return idleMs
    }
    const now = Date.now()
    if (pending?.sha !== sha) pending = { sha, since: now }
    while (attempts.length && attempts[0]! <= now - 3_600_000) attempts.shift()
    if (attempts.length >= 50) {
      report('Waiting for the release check budget to reset.')
      return retryMs
    }
    attempts.push(now)
    report('Checking CI for ' + sha)
    if (!(await releases.prepare(sha))) return now - pending.since < retryMs ? 10_000 : retryMs

    pending = undefined
    if (await switchRelease(previous, sha, listener)) {
      blocked = undefined
      await releases.prune(previous ? [sha, previous] : [sha])
    } else {
      blocked = sha
      report('Rolled back ' + sha + ' to ' + previous + '. Push a fix or restart to retry.')
    }
    return idleMs
  }
}

async function main() {
  process.umask(0o077)
  if (process.argv.length > 2 && process.argv[2] !== '--prepare') {
    throw new Error('Expected --prepare or no arguments')
  }
  const uid = process.getuid?.()
  if (!uid) throw new Error('Use an unprivileged service account')
  const home = homedir()
  const root = join(home, '.local', 'share', 'piteser')
  const secrets = join(home, '.config', 'piteser', 'slack.env')
  const permissions = await stat(secrets)
  if (!permissions.isFile() || permissions.uid !== uid || permissions.mode & 0o077) {
    throw new Error('The source configuration must be private to the service account')
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const releases = releaseStore(root, secrets, log)
  const state = join(root, 'current.json')
  if (process.argv[2] === '--prepare') {
    const expected = process.argv[3]
    const sha = expected ?? (await releases.latest())
    if (!isCommit(sha)) throw new Error('Invalid release identifier')
    if (!(await releases.prepare(sha))) {
      if (!expected) throw new Error('No approved release')
      process.exitCode = notApproved
      return
    }
    log('Prepared ' + sha + ' and verified configured bot identities without starting a listener.')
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
      log('Event listener ready on ' + sha)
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

  let lastNotice: string | undefined
  const notice = (message: string) => {
    if (message !== lastNotice) log(message)
    lastNotice = message
  }
  const poll = releasePoller(
    { ...releases, prepare: prepareRelease },
    listener,
    () => current,
    notice,
  )
  while (!stopping) {
    let next = retryMs
    try {
      next = await poll()
    } catch {
      if (!alive(child)) throw new Error('No active listener')
      notice('Release check or preparation failed. Keeping the current listener.')
    }
    await delay(next)
  }
}

if (import.meta.main) {
  main().catch(() => {
    log(
      process.argv[2] === '--prepare'
        ? 'Preflight failed. Check the release stage, network and configuration.'
        : 'Service startup failed. Check the local configuration, network and release status.',
    )
    process.exit(1)
  })
}
