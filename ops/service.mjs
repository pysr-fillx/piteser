// Install this supervisor separately from the application it updates.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isCommit, releaseStore } from './releases.mjs'

const log = message => console.log(new Date().toISOString(), message)
const alive = child => child?.pid && child.exitCode === null && child.signalCode === null

export async function stop(child) {
  if (!alive(child)) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8000)
  try { await exited } finally { clearTimeout(timeout) }
}

export async function ready(child, timeoutMs = 60000, settleMs = 3000) {
  // Only a successful Slack Socket Mode hello causes the app to signal readiness.
  await new Promise((resolve, reject) => {
    let settling
    const timeout = setTimeout(fail, timeoutMs)
    function finish(error) {
      clearTimeout(timeout)
      clearTimeout(settling)
      child.off('error', fail)
      child.off('exit', fail)
      child.off('message', onMessage)
      if (error) reject(error)
      else resolve()
    }
    function fail() { finish(new Error('Listener failed to become ready')) }
    function onMessage(message) {
      if (message?.type === 'ready' && !settling) settling = setTimeout(finish, settleMs)
    }
    child.once('error', fail)
    child.once('exit', fail)
    child.on('message', onMessage)
    if (!alive(child)) fail()
  })
}

export async function switchRelease(previous, next, listener) {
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
  if (process.getuid() === 0) throw new Error('Use an unprivileged service account')
  const home = homedir()
  const root = join(home, '.local', 'share', 'piteser')
  const secrets = join(home, '.config', 'piteser', 'slack.env')
  const permissions = await stat(secrets)
  if (!permissions.isFile() || permissions.uid !== process.getuid() || (permissions.mode & 0o077)) {
    throw new Error('The Slack configuration must be private to the service account')
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const releases = releaseStore(root, secrets, log)
  const state = join(root, 'current.json')
  if (process.argv.includes('--prepare')) {
    const sha = await releases.latest()
    if (!await releases.prepare(sha)) throw new Error('No approved release')
    log('Prepared ' + sha + ' and verified Slack credentials without starting a listener.')
    return
  }

  let child, current, stopping = false
  const listener = {
    async stop() {
      const active = child
      child = undefined
      await stop(active)
    },
    async start(sha, previous) {
      if (stopping || child) throw new Error('Cannot start another listener')
      const cwd = releases.folder(sha)
      child = fork(join(cwd, 'src/main.js'), [], {
        cwd, env: { HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', NODE_ENV: 'production' },
        execArgv: ['--env-file=' + secrets], stdio: ['ignore', 'ignore', 'ignore', 'ipc']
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
    }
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
  const saved = await readFile(state, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (saved) {
    const { sha, previous } = JSON.parse(saved)
    if (!isCommit(sha)) throw new Error('Invalid current release')
    await listener.start(sha, previous)
  }

  let blocked, lastNotice
  const notice = message => {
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
            await releases.prune([sha, previous])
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
