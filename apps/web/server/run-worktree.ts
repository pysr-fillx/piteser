import { fork } from 'node:child_process'
import { once } from 'node:events'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import { finished } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { projectKey } from '@piteser/core/participation'
import {
  maxRunAttempts,
  runCheck,
  runInput,
  runReasoningEffort,
  runResult,
  workRun,
  type RunBrief,
  type RunCheck,
  type WorkRun,
} from '@piteser/core/runs'
import {
  captureChanges,
  PublicationError,
  publishSettings,
  type Changes,
} from './run-publication.ts'

const absolute = z.string().refine(isAbsolute)
const project = z.strictObject({
  project: z.string().trim().min(1).max(80),
  work: z.strictObject({ id: z.int().positive(), version: z.int().positive() }).optional(),
  repository: absolute,
  base: workRun.shape.baseCommit.unwrap(),
  runner: absolute,
  automation: z
    .strictObject({ verifier: absolute, pullRequest: publishSettings.optional() })
    .optional(),
})
export type RunProject = z.infer<typeof project>

// The host can bind an individual review to its PR head. Never parse a ref,
// path or commit out of the Work description.
export function runProjectKey(name?: string, work?: RunProject['work']) {
  const key = projectKey(name)
  return key && JSON.stringify([key, work?.id, work?.version])
}

function trusted(path: string, kind: 'directory' | 'private' | 'executable') {
  if (!isAbsolute(path)) throw new Error('Use absolute paths.')
  const stat = lstatSync(path)
  if (
    (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) ||
    (stat.uid !== process.getuid?.() && stat.uid !== 0) ||
    stat.mode & (kind === 'private' ? 0o077 : 0o022) ||
    (kind === 'executable' && stat.mode & 0o6000)
  )
    throw new Error('Unsafe Run configuration.')
  if (kind === 'executable') accessSync(path, constants.X_OK)
  return realpathSync(path)
}

export function runProjects(env: NodeJS.ProcessEnv) {
  const projects = new Map<string, RunProject>()
  const file = env.PITESER_WORK_RUNS_FILE?.trim()
  if (!file) return projects
  try {
    const config = trusted(file, 'private')
    for (const entry of z.array(project).parse(JSON.parse(readFileSync(config, 'utf8')))) {
      const key = runProjectKey(entry.project, entry.work)
      const repository = trusted(entry.repository, 'directory')
      const runner = trusted(entry.runner, 'executable')
      const verifier = entry.automation && trusted(entry.automation.verifier, 'executable')
      trusted(join(repository, '.git'), 'directory')
      if (!key || projects.has(key) || config.startsWith(repository + sep) || verifier === runner)
        throw new Error()
      projects.set(key, {
        ...entry,
        repository,
        runner,
        automation: verifier ? { ...entry.automation, verifier } : undefined,
      })
    }
    for (const { runner, automation } of projects.values()) {
      for (const { repository } of projects.values())
        if (
          runner.startsWith(repository + sep) ||
          automation?.verifier.startsWith(repository + sep)
        )
          throw new Error()
    }
    return projects
  } catch {
    throw new Error('Check the private Work Runs configuration.')
  }
}

// No shell, inherited environment or stderr capture. Kill the process group
// on cancellation, timeout, oversized output, or a runner leaving children.
async function execute(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  input = '',
) {
  signal.throwIfAborted()
  const child = fork(new URL('./run-supervisor.ts', import.meta.url), [file, ...args], {
    cwd,
    env,
    execArgv: [],
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
  const chunks: Buffer[] = []
  let bytes = 0
  const kill = () => {
    if (child.connected) child.disconnect()
  }
  signal.addEventListener('abort', kill, { once: true })
  try {
    child.stdout!.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= 128 * 1024) chunks.push(chunk)
      else kill()
    })
    child.stdin!.on('error', kill)
    child.stdin!.end(input)
    // A fork disconnected before startup can exit without emitting 'close'.
    const [[code]] = await Promise.all([once(child, 'exit'), finished(child.stdout!)])
    if (code !== 0 || signal.aborted || bytes > 128 * 1024) throw new Error('Run process failed.')
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    signal.removeEventListener('abort', kill)
    kill()
  }
}

export async function runInWorktree(
  directory: string,
  target: RunProject,
  run: WorkRun,
  signal: AbortSignal,
  authorize: (worktree: string, checks: RunCheck[] | null) => boolean,
  brief?: RunBrief,
) {
  const root = join(realpathSync(directory), 'runs')
  if (
    root === target.repository ||
    root.startsWith(target.repository + sep) ||
    target.repository.startsWith(root + sep)
  )
    throw new Error('Keep Runs outside the source checkout.')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  trusted(root, 'directory')
  const working = mkdtempSync(join(root, 'run-'))
  let retained = false
  try {
    const cwd = join(working, 'checkout')
    const home = join(working, 'home')
    mkdirSync(home, { mode: 0o700 })
    const env = {
      HOME: home,
      TMPDIR: home,
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_NO_LAZY_FETCH: '1',
    }
    const git = (path: string, ...args: string[]) =>
      execute(
        '/usr/bin/git',
        ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
        path,
        env,
        signal,
      )

    // A linked tree of the host repository would share its config, refs and
    // remotes. Import only the approved local snapshot into a new private repo.
    const repo = join(working, 'repository.git')
    const repository = trusted(target.repository, 'directory')
    trusted(join(repository, '.git'), 'directory')
    const source = pathToFileURL(repository).href
    await git(working, 'init', '--bare', '--template=', repo)
    await git(
      repo,
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--depth=1',
      '--no-write-fetch-head',
      source,
      target.base,
    )
    await git(repo, 'worktree', 'add', '--detach', '--', cwd, target.base)
    if ((await git(cwd, 'rev-parse', 'HEAD')).trim() !== target.base)
      throw new Error('Incorrect base.')

    const { id, workId, workVersion, agentId, task, baseCommit, model } = run
    const checks = run.checks?.slice() ?? null
    const verifier = target.automation?.verifier
    const publish = target.automation?.pullRequest
    const baseTree = publish ? (await git(cwd, 'rev-parse', target.base + '^{tree}')).trim() : ''
    async function changedFiles() {
      const changes = await git(
        cwd,
        'diff',
        '--name-only',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '-z',
        target.base,
        '--',
      )
      const untracked = await git(cwd, 'ls-files', '--others', '--exclude-standard', '-z', '--')
      return (changes + untracked).split('\0').filter(Boolean)
    }
    let changes: Changes | undefined
    if (checks && (!brief || !verifier)) throw new Error('Missing verification policy.')
    const recheck = () => {
      signal.throwIfAborted()
      return authorize(basename(working) + '/checkout', checks)
    }
    let summary = ''
    // Corrections use the same checkout and the same overall time budget.
    // The runner is never allowed to provide its own verification result.
    for (;;) {
      if (!recheck()) return
      retained = true
      const previous = checks?.at(-1)
      const input = runInput.parse({
        runId: id,
        workId,
        workVersion,
        agentId,
        task,
        baseCommit,
        model,
        reasoningEffort: runReasoningEffort,
        ...(checks && {
          automation: {
            ...brief,
            attempt: checks.length + 1,
            feedback: previous?.status === 'retry' ? previous.feedback : null,
          },
        }),
      })
      const invoke = (file: string) =>
        execute(trusted(file, 'executable'), [], cwd, env, signal, JSON.stringify(input))
      let check: RunCheck
      let failure = 'The runner did not return a valid result for the selected model.'
      try {
        const result = runResult.parse(JSON.parse(await invoke(target.runner)))
        if (result.model !== input.model) throw new Error('Unexpected Run model.')
        summary = result.summary
        if (!checks || !verifier || !brief) break
        if (!recheck()) return
        const candidate = publish
          ? captureChanges(cwd, publish, await changedFiles(), baseTree)
          : undefined
        failure = 'The verifier did not provide a valid check for each completion criterion.'
        check = runCheck.parse(JSON.parse(await invoke(verifier)))
        if (check.status === 'passed' && check.evidence.length !== brief.acceptanceCriteria.length)
          throw new Error('Incomplete evidence.')
        if (check.status === 'passed' && publish && candidate) {
          if (
            !isDeepStrictEqual(
              candidate,
              captureChanges(cwd, publish, await changedFiles(), baseTree),
            )
          )
            throw new PublicationError(
              'Files changed during verification. Verify the revised checkout again.',
            )
          changes = candidate
        }
      } catch (error) {
        if (!checks || signal.aborted) throw error
        check = {
          status: 'retry',
          feedback: error instanceof PublicationError ? error.message : failure,
        }
      }
      checks.push(check)
      if (check.status === 'passed') break
      summary = check.feedback
      if (check.status === 'blocked' || checks.length >= maxRunAttempts) break
    }
    const files = (await changedFiles()).filter((file) => file && file.length <= 512).slice(0, 50)
    return { summary, files, checks, changes }
  } finally {
    // Remove only unlaunched scratch directories. Once handed to a runner,
    // even a cancelled or failed tree may contain useful work for the owner.
    if (!retained) await rm(working, { recursive: true, force: true })
  }
}
