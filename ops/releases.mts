// The deployment host reads public GitHub metadata. It needs no GitHub credential.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const repository = 'pysr-fillx/piteser'
const repositoryId = 1509878906
const workflowId = 466634821
const remote = 'https://github.com/' + repository + '.git'
const api = 'https://api.github.com/repos/' + repository + '/actions/workflows/ci.yml/runs'

// Both supervisor modules are copied to the host without node_modules.
function isRecord(value: unknown): value is Record<string, unknown> {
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

type RunCommand = (
  program: string,
  args: string[],
  cwd: string,
  timeout: number,
) => Promise<unknown>

// The native test process gets no Slack environment. Only verified main can
// reach this step. Reinstall from the lock before running the release.
export async function checkCandidate(run: RunCommand, directory: string) {
  const flags = ['--prefer-offline', '--ignore-scripts', '--no-fund', '--no-audit']
  await run('npm', ['ci', '--include=dev', ...flags], directory, 180000)
  await run('/bin/bash', ['ops/check-macos.sh'], directory, 120000)
  // The paired app is static at this point. Only the listener runs on the host.
  await run('npm', ['ci', '--workspace=@piteser/bot', '--omit=dev', ...flags], directory, 180000)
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
        await checkCandidate(run, tmp)
        report('Native tests and launchd validation passed for ' + sha)
        await rename(tmp, target)
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    }
    // This command calls auth.test only, so the existing listener stays active.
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
