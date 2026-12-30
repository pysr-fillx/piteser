// The deployment host reads public GitHub metadata. It needs no GitHub credential.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const repository = 'pysr-fillx/piteser'
export const repositoryId = 1509878906
export const workflowId = 466634821
const remote = 'https://github.com/' + repository + '.git'
const api = 'https://api.github.com/repos/' + repository + '/actions/workflows/ci.yml/runs'

// Both supervisor modules are copied to the host without node_modules.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isCommit(sha: unknown): sha is string {
  return typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)
}

// Filter again on the host, including the repository identity in case of a rename.
export function approved(run: unknown, sha: unknown) {
  return (
    isCommit(sha) &&
    isRecord(run) &&
    isRecord(run.repository) &&
    run.repository.id === repositoryId &&
    isRecord(run.head_repository) &&
    run.head_repository.id === repositoryId &&
    run.workflow_id === workflowId &&
    run.path === '.github/workflows/ci.yml' &&
    run.event === 'push' &&
    run.head_branch === 'main' &&
    run.head_sha === sha &&
    run.status === 'completed' &&
    run.conclusion === 'success'
  )
}

export async function passedCI(sha: string) {
  if (!isCommit(sha)) return false
  const query = new URLSearchParams({ branch: 'main', event: 'push', head_sha: sha, per_page: '1' })
  const res = await fetch(api + '?' + query, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'piteser-deployer' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error('GitHub Actions status unavailable')
  const body = await res.json()
  return isRecord(body) && Array.isArray(body.workflow_runs) && approved(body.workflow_runs[0], sha)
}

type StageCommand = (
  label: string,
  program: string,
  args: string[],
  cwd: string,
  timeout: number,
) => Promise<unknown>

// Only a verified main push reaches this step. Build in a disposable copy so
// npm can install the runtime in the original clean checkout at the same time.
export async function checkCandidate(stage: StageCommand, directory: string) {
  const flags = ['--prefer-offline', '--ignore-scripts', '--no-fund', '--no-audit']
  const build = await mkdtemp(join(dirname(directory), '.build-'))
  try {
    await cp(directory, build, { recursive: true, verbatimSymlinks: true })
    async function check() {
      await stage('Test install', 'npm', ['ci', '--include=dev', ...flags], build, 180000)
      await stage('Native checks', '/bin/bash', ['ops/check-macos.sh'], build, 120000)
      await stage('Web build', 'npm', ['run', 'build'], build, 120000)
    }
    // Both installs must stop writing before either directory can be removed.
    const results = await Promise.allSettled([
      check(),
      stage(
        'Runtime install',
        'npm',
        ['ci', '--workspace=@piteser/bot', '--workspace=@piteser/web', '--omit=dev', ...flags],
        directory,
        180000,
      ),
    ])
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
    await rename(join(build, 'apps/web/dist'), join(directory, 'apps/web/dist'))
  } finally {
    await rm(build, { recursive: true, force: true })
  }
}

export function releaseStore(
  root: string,
  secrets: string,
  report: (message: string) => void = () => {},
) {
  const releases = join(root, 'releases')
  // Do not pass application credentials, interactive Git helpers or personal npm
  // settings to the checkout and install commands.
  const env = {
    HOME: join(root, 'build-home'),
    PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    NPM_CONFIG_USERCONFIG: '/dev/null',
    NPM_CONFIG_AUDIT: 'false',
    NPM_CONFIG_FUND: 'false',
  }
  const run = (program: string, args: string[], cwd = root, timeout = 30000) =>
    exec(program, args, { cwd, env, timeout, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' })
  const folder = (sha: unknown) => {
    if (!isCommit(sha)) throw new Error('Invalid release identifier')
    return join(releases, sha)
  }

  async function latest() {
    const { stdout } = await run('git', [
      'ls-remote',
      '--exit-code',
      '--refs',
      remote,
      'refs/heads/main',
    ])
    const sha = stdout.split('\t')[0]
    if (!isCommit(sha)) throw new Error('Invalid main commit')
    return sha
  }

  async function prepare(sha: string) {
    const target = folder(sha)
    if (!(await passedCI(sha))) return false
    await mkdir(releases, { recursive: true, mode: 0o700 })
    await mkdir(env.HOME, { recursive: true, mode: 0o700 })
    if (!existsSync(target)) {
      const tmp = await mkdtemp(join(releases, '.stage-'))
      try {
        await run(
          'git',
          [
            'clone',
            '--quiet',
            '--depth=1',
            '--no-tags',
            '--single-branch',
            '--branch=main',
            remote,
            tmp,
          ],
          root,
          90000,
        )
        const { stdout } = await run('git', ['rev-parse', 'HEAD'], tmp)
        if (stdout.trim() !== sha) return false
        await rm(join(tmp, '.git'), { recursive: true })
        const stage: StageCommand = async (label, program, args, cwd, timeout) => {
          const start = performance.now()
          try {
            await run(program, args, cwd, timeout)
          } catch (error) {
            // Never forward arbitrary child output into the service log.
            report(label + ' failed for ' + sha)
            if (isRecord(error) && typeof error.stderr === 'string') {
              const groups = /^Failed group: (simulations|integrations)$/gm
              for (const [group] of error.stderr.matchAll(groups)) report(group)
            }
            throw error
          }
          report(label + ' passed in ' + Math.round(performance.now() - start) + ' ms')
        }
        await checkCandidate(stage, tmp)
        report('Native tests and launchd validation passed for ' + sha)
        await rename(tmp, target)
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    }
    // Verify the configured accounts without taking over either event stream.
    await run(process.execPath, ['--env-file=' + secrets, 'src/main.js', '--doctor'], target, 30000)
    return (await latest()) === sha
  }

  async function prune(keep: readonly string[]) {
    for (const entry of await readdir(releases, { withFileTypes: true })) {
      if (entry.isDirectory() && isCommit(entry.name) && !keep.includes(entry.name)) {
        await rm(folder(entry.name), { recursive: true, force: true })
      }
    }
  }
  return { latest, folder, prepare, prune }
}
