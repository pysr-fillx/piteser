import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { z } from 'zod'
import { safeSpecialistPath } from './project-search.ts'

type Result = { status: 'passed' | 'failed' | 'unavailable'; passed?: number; failed?: number }
const unavailable: Result = { status: 'unavailable' }
const exec = promisify(execFile)
const counts = z.tuple([z.int().nonnegative(), z.int().nonnegative()])

// Run inside the container. A separate pipe for Node's summary keeps stdout
// and stderr out of both the result and Docker's output.
const reporter = `
import { writeSync } from 'node:fs'
export default async function* (events) {
  for await (const { type, data } of events) {
    if (type !== 'test:summary' || data.file) continue
    const { passed, failed, cancelled } = data.counts
    writeSync(3, JSON.stringify([passed, failed + cancelled]))
  }
}`

// Only the bootstrap can write files or spawn a process. Node's permission
// model keeps tests in one process with read access to the staged files.
const bootstrap = `
const fs = require('node:fs')
const { files, tests } = JSON.parse(fs.readFileSync(0, 'utf8'))
for (const [name, text] of files) {
  fs.mkdirSync(require('node:path').dirname(name), { recursive: true })
  fs.writeFileSync(name, text, { flag: 'wx' })
}
const run = require('node:child_process').spawn(process.execPath, [
  '--permission', '--allow-fs-read=/work', '--test', '--test-isolation=none',
  '--test-reporter=data:text/javascript;base64,${Buffer.from(reporter).toString('base64')}',
  '--', ...tests,
], {
  env: {}, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
  timeout: 20000, killSignal: 'SIGKILL',
})
// Some local Docker proxies close idle output streams after stdin ends.
const heartbeat = setInterval(() => process.stdout.write(' '), 250)
let report = ''
run.stdio[3].on('data', chunk => {
  report += chunk
  if (report.length > 128) process.exit(2)
})
run.on('error', () => process.exit(2))
run.on('close', code => {
  clearInterval(heartbeat)
  if (![0, 1].includes(code)) process.exit(2)
  const [passed, failed] = JSON.parse(report)
  if (Boolean(failed) !== Boolean(code)) process.exit(2)
  process.stdout.write(JSON.stringify([passed, failed]))
})
`

export function supportedFile(path: string) {
  return (
    safeSpecialistPath(path) &&
    !path.startsWith('.') &&
    (/\.(?:[cm]?[jt]s|json)$/.test(path) || /(?:^|\/)wrangler\.jsonc$/.test(path))
  )
}

export async function isolatedCheck(
  files: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Promise<Result> {
  signal.throwIfAborted()
  if (!files.size || files.size > 64) return unavailable
  let bytes = 0
  const tests: string[] = []
  for (const [path, text] of files) {
    if (!supportedFile(path) || text.includes('\0')) return unavailable
    const size = Buffer.byteLength(text)
    bytes += size
    if (size > 128 * 1024 || bytes > 1024 * 1024) return unavailable
    if (/(?:^|[./])(?:test|spec)\.[cm]?[jt]s$/.test(path)) tests.push(path)
  }
  if (!tests.length) return unavailable

  const docker = ['/usr/bin/docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker'].find(
    existsSync,
  )
  if (!docker) return unavailable
  const name = 'piteser-check-' + randomUUID()
  const host = ['--host', 'unix:///var/run/docker.sock']
  const options = {
    cwd: '/',
    env: { HOME: '/var/empty', DOCKER_CONFIG: '/var/empty', PATH: '/usr/bin:/bin' },
    maxBuffer: 4096,
    killSignal: 'SIGKILL' as const,
  }
  // No checkout, host mount, Docker context, package install or network.
  // A private tmpfs disappears even when a test exhausts its resource limit.
  const args = [
    ...host,
    'run',
    '--rm',
    '--interactive',
    '--name',
    name,
    '--pull=never',
    '--network=none',
    '--read-only',
    '--log-driver=none',
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=48',
    '--memory=256m',
    '--memory-swap=256m',
    '--cpus=1',
    '--ulimit=nofile=128:128',
    '--tmpfs=/work:rw,noexec,nosuid,nodev,mode=0700,uid=65534,gid=65534,size=8388608',
    '--workdir=/work',
    '--entrypoint=/usr/local/bin/node',
    'node:24-slim',
    '-e',
    bootstrap,
  ]
  try {
    const run = exec(docker, args, { ...options, timeout: 30000, signal })
    run.child.stdin?.on('error', () => {}).end(JSON.stringify({ files: [...files], tests }))
    const [passed, failed] = counts.parse(JSON.parse((await run).stdout))
    signal.throwIfAborted()
    if (!passed && !failed) return unavailable
    return { status: failed ? 'failed' : 'passed', passed, failed }
  } catch {
    // Killing the CLI alone does not reliably stop the container. Use the
    // private, unpredictable name and an independent bounded cleanup command.
    await exec(docker, [...host, 'rm', '--force', name], { ...options, timeout: 5000 }).catch(
      () => {},
    )
    signal.throwIfAborted()
    return unavailable
  }
}
