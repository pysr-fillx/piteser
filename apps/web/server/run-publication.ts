import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { runCli } from '@piteser/core/cli'
import { pullTarget, type RunPullRequest, type WorkRun } from '@piteser/core/runs'

const path = z
  .string()
  .min(1)
  .max(320)
  .refine(
    (p) =>
      p.split('/').every((s) => /^[\w()[\] -][\w.()[\] -]*$/.test(s) && s.trim() === s) &&
      !/(^|\/)piteser-review-\d+(-\d+)?\.md$/i.test(p),
  )

// Repository, branch, file access and external copy come only from the host.
// In particular, no Work text, discussion or model summary goes to GitHub.
export const publishSettings = pullTarget.extend({
  paths: z
    .array(path)
    .min(1)
    .max(50)
    .refine((ps) => new Set(ps).size === ps.length),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n\0]+$/)
    .optional(),
  body: z.string().trim().min(1).max(32000).optional(),
})
type Settings = z.infer<typeof publishSettings>
type File = { path: string; mode: '100644' | '100755'; type: 'blob'; content: string }
export type Changes = { base_tree: string; tree: File[] }
const sha = z.string().regex(/^[a-f0-9]{40}$/)

export class PublicationError extends Error {}

// Snapshot twice so a test, formatter or verifier cannot add unverified bytes.
// Read only ordinary UTF-8 files. Never run git from the checkout with host credentials.
export function captureChanges(
  cwd: string,
  settings: Settings,
  files: string[],
  baseTree: string,
): Changes {
  if (!files.length)
    throw new PublicationError('No changes to publish. The agent must edit the project files.')
  const tree: File[] = []
  let size = 0
  for (const name of files) {
    if (!settings.paths.includes(name))
      throw new PublicationError('A change is outside the approved pull request files.')
    const file = join(cwd, name)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 256 * 1024 ||
      realpathSync(file) !== file
    )
      throw new PublicationError('Only regular project files up to 256 KiB can be published.')
    const bytes = readFileSync(file)
    size += bytes.length
    const content = bytes.toString('utf8')
    if (size > 1024 * 1024 || bytes.includes(0) || !Buffer.from(content).equals(bytes))
      throw new PublicationError('Publish only UTF-8 text changes up to 1 MiB in total.')
    tree.push({ path: name, mode: stat.mode & 0o100 ? '100755' : '100644', type: 'blob', content })
  }
  return { base_tree: sha.parse(baseTree), tree }
}

export type GitHubRequest = (
  endpoint: string,
  body: unknown,
  signal: AbortSignal,
) => Promise<unknown>

export const githubRequest: GitHubRequest = async (endpoint, body, signal) => {
  const post = body !== undefined
  const result = await runCli(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      '--header',
      'X-GitHub-Api-Version: 2026-03-10',
      '--method',
      post ? 'POST' : 'GET',
      ...(post ? ['--input', '-'] : []),
      endpoint,
    ],
    signal,
    post ? JSON.stringify(body) : undefined,
  )
  if (result.failed) throw new Error('GitHub request failed.')
  return JSON.parse(result.stdout) as unknown
}

const ref = z.object({ ref: z.string(), object: z.object({ sha, type: z.literal('commit') }) })
const object = z.object({ sha })
const side = z.object({ ref: z.string(), sha, repo: z.object({ full_name: z.string() }) })
const pull = z.object({ number: z.int().positive(), state: z.string(), head: side, base: side })

// Save the commit before making a branch visible. A crash after either remote
// write resumes this exact commit, never another edit or a force push.
export async function publishChanges(
  settings: Settings,
  run: WorkRun,
  changes: Changes | undefined,
  signal: AbortSignal,
  checkpoint: (receipt: RunPullRequest | null) => boolean,
  request: GitHubRequest = githubRequest,
) {
  const { repository, baseBranch } = settings
  const branch = 'piteser/work-' + run.workId + '-v' + run.workVersion
  const title =
    settings.title ?? 'Implement W-' + run.workId + ' (revision ' + run.workVersion + ')'
  const root = 'repos/' + repository
  const label =
    'Piteser Work W-' + run.workId + ' · revision ' + run.workVersion + ' · Run ' + run.id
  let receipt = run.pullRequest
  const guard = () => {
    signal.throwIfAborted()
    if (!checkpoint(receipt)) throw new Error('Publication revoked.')
  }
  const api = (route: string, body?: unknown) => {
    guard()
    return request(root + route, body, signal)
  }
  const checkBase = async () => {
    const current = ref.parse(await api('/git/ref/heads/' + baseBranch))
    if (current.ref !== 'refs/heads/' + baseBranch || current.object.sha !== run.baseCommit)
      throw new PublicationError(
        'The target branch has moved. Refresh the base and verify the change again.',
      )
  }
  if (!receipt) {
    if (!changes || !changes.tree.length || !run.baseCommit || branch === baseBranch)
      throw new PublicationError('A verified change and a separate target branch are required.')
    await checkBase()
    const parent = z.object({ tree: object }).parse(await api('/git/commits/' + run.baseCommit))
    if (parent.tree.sha !== changes.base_tree)
      throw new PublicationError('The checkout does not match the target repository.')
    const tree = object.parse(await api('/git/trees', changes))
    if (tree.sha === changes.base_tree)
      throw new PublicationError('The verified files have no changes to publish.')
    const commit = object.parse(
      await api('/git/commits', {
        message: title + '\n\n' + label,
        tree: tree.sha,
        parents: [run.baseCommit],
      }),
    )
    receipt = { repository, baseBranch, branch, commit: commit.sha, number: null }
    guard()
  }
  const expected = receipt
  if (
    expected.repository !== repository ||
    expected.baseBranch !== baseBranch ||
    expected.branch !== branch ||
    branch === baseBranch
  )
    throw new PublicationError('The pull request destination has changed.')
  const head = 'refs/heads/' + branch
  function validateBranch(value: unknown) {
    const remote = ref.parse(value)
    if (remote.ref !== head || remote.object.sha !== expected.commit)
      throw new PublicationError(
        'The agent branch points to a different commit. It was left untouched.',
      )
  }
  const findBranch = async () => {
    const refs = z.array(ref).parse(await api('/git/matching-refs/heads/' + branch))
    const found = refs.find((r) => r.ref === head)
    if (found) validateBranch(found)
    return !!found
  }
  const validatePull = (value: unknown) => {
    const pr = pull.parse(value)
    if (
      pr.state !== 'open' ||
      pr.head.ref !== branch ||
      pr.head.sha !== expected.commit ||
      pr.base.ref !== baseBranch ||
      pr.base.sha !== run.baseCommit ||
      [pr.head, pr.base].some((s) => s.repo.full_name.toLowerCase() !== repository.toLowerCase())
    )
      throw new PublicationError(
        'The matching pull request is closed or its target or head changed.',
      )
    return { ...expected, number: pr.number }
  }
  const findPull = async () => {
    const owner = repository.split('/')[0]!
    const list = z
      .array(z.unknown())
      .parse(await api('/pulls?state=all&head=' + encodeURIComponent(owner + ':' + branch)))
    if (list.length > 1)
      throw new PublicationError('More than one pull request matches the agent branch.')
    return list.length ? validatePull(list[0]) : null
  }
  const existing = await findPull()
  if (existing) return existing
  await checkBase()
  if (!(await findBranch())) {
    try {
      validateBranch(await api('/git/refs', { ref: head, sha: expected.commit }))
    } catch (error) {
      if (!(await findBranch())) throw error
    }
  }
  await checkBase()
  validateBranch(await api('/git/ref/heads/' + branch))
  try {
    return validatePull(
      await api('/pulls', {
        title,
        body: [settings.body, label].filter(Boolean).join('\n\n'),
        base: baseBranch,
        head: branch,
        draft: true,
      }),
    )
  } catch (error) {
    const created = await findPull()
    if (created) return created
    throw error
  }
}
