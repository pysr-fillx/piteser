import { execFile } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

export type Project = { repo: string; path: string; aliases: string[]; ref?: string }
export type ProjectHit = {
  repo: string
  sha: string
  path: string
  line?: number
  terms: string[]
  exact: boolean
}
export type SearchResult = { checked: number; unavailable: number; hits: ProjectHit[] }
type Ranked = ProjectHit & { score: number }

const run = promisify(execFile)
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const extensions =
  'ts tsx js jsx mjs cjs mts py go rb rs java kt swift dart sh bash cs php sql vue svelte html css yml yaml toml tf timer service cron md mdx rst'.split(
    ' ',
  )
const files = extensions
  .map((ext) => '*.' + ext)
  .concat('Makefile', 'Dockerfile', 'Jenkinsfile', 'crontab')

// Use only committed blobs in this exact checkout. No parent discovery, external
// diff drivers, working tree filters, credential helpers or partial-clone fetches.
async function git(path: string, args: string[], signal: AbortSignal, input = '') {
  const command = run(
    '/usr/bin/git',
    [
      '--no-pager',
      '--git-dir=' + join(path, '.git'),
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      ...args,
    ],
    {
      cwd: path,
      signal,
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
      },
    },
  )
  // Git may exit before reading stdin on a missing revision or cancellation.
  command.child.stdin?.on('error', () => {}).end(input)
  try {
    return (await command).stdout
  } catch (error) {
    if (args[0] === 'grep' && error instanceof Error && 'code' in error && error.code === 1)
      return ''
    throw error
  }
}

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
const variants = (term: string) => [term, term.replaceAll(' ', '_'), term.replaceAll(' ', '-')]
const synonyms = {
  'google chat': [
    'gchat',
    'chat.googleapis.com',
    'googlechat',
    'google chat webhook',
    'google chat webhook url',
  ],
  slack: ['hooks.slack.com', 'slack webhook', 'slack webhook url'],
  telegram: ['api.telegram.org'],
  weekly: ['every week', 'once a week'],
  monday: ['mondays'],
  daily: ['every day'],
  schedule: ['scheduled', 'scheduler', 'cron', 'oncalendar', 'timer'],
  report: ['reports', 'digest', 'summary'],
  notifications: ['notification', 'notify', 'alerts', 'notices'],
}
const topics = new Set(
  [
    'analytics billing checkout payments subscriptions inventory dashboard welcome panel button',
    'menu settings profile onboarding login signup search navigation footer header sidebar cart',
    'orders pricing invoice export import catalog calendar filters layout theme mobile dialog',
    'banner modal page screen card form message label toolbar widget preferences account',
  ]
    .join(' ')
    .split(' '),
)

function queryFor(text: string, projects: readonly Project[]) {
  // Do not copy arbitrary message tokens (names, addresses, keys) into the
  // report. Only a short quoted feature title can extend this vocabulary.
  const clean = text
    .slice(0, 8000)
    .toLowerCase()
    .replace(/<[^>]*>/g, ' ')
    .split(/\s+/)
    .filter((word) => !word.includes('@') && !word.includes('://'))
    .join(' ')
  const body = ' ' + normalize(clean) + ' '
  const mentions = (word: string) => body.includes(' ' + word + ' ')
  const aliases = (project: Project) =>
    [...project.aliases, project.repo.split('/').at(-1)!].map(normalize).filter(Boolean)
  const names = new Set(projects.flatMap(aliases))
  const patterns = new Map<string, string>()
  const titles = new Set<string>()
  function add(term: string, forms: string[] = []) {
    for (const form of [term, ...forms]) {
      for (const literal of variants(form)) patterns.set(literal, term)
    }
  }
  for (const [term, forms] of Object.entries(synonyms)) {
    if ([term, ...forms].some(mentions)) add(term, forms)
  }
  const weekly = patterns.has('weekly') || patterns.has('monday')
  if (weekly) {
    add('schedule', synonyms.schedule)
    add('daily', synonyms.daily)
  }
  if (mentions('google chat') || mentions('slack')) add('telegram', synonyms.telegram)
  for (const match of clean.matchAll(/["“`]([a-z]{2,18}(?:[ _-][a-z]{2,18}){1,4})["”`]/g)) {
    const title = normalize(match[1]!)
    const words = title.split(' ')
    if (
      title.length > 48 ||
      names.has(title) ||
      words.some((word) => names.has(word)) ||
      !words.some((word) => topics.has(word)) ||
      words.some((word) => /^(?:key|secret|token|password|webhook|email|phone|user)$/.test(word))
    )
      continue
    titles.add(title)
    add(title)
    if (titles.size === 3) break
  }
  const subjects = new Set([...titles].flatMap((title) => title.split(' ')))
  const focus = [...topics]
    .filter((word) => (subjects.size ? subjects.has(word) : mentions(word)))
    .slice(0, 4)
  for (const term of focus) add(term)
  return {
    patterns,
    titles,
    focus,
    weekly,
    preferred: (project: Project) => aliases(project).some(mentions),
  }
}

function safePath(path: string) {
  return (
    path.length <= 240 &&
    /^(?:\.github\/workflows\/)?[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(path) &&
    !/(?:xox[a-z]-|gh[a-z]_|github_pat_|AKIA[A-Z\d]{16})/i.test(path) &&
    !/(?:\/\.|\.\.|\/\/|[a-z0-9]{32}|(?:^|[._/-])(?:vendor|dist|node_modules|coverage|secrets?|credentials?|tokens?|keys?|passwords?|env)(?:[._/-]|$)|\.min\.)/i.test(
      path,
    )
  )
}

function rank(
  project: Project,
  sha: string,
  query: ReturnType<typeof queryFor>,
  byFile: Map<string, Map<string, number>>,
) {
  const results: Ranked[] = []
  const preferred = query.preferred(project)
  for (const [path, lines] of byFile) {
    const title = [...query.titles].find((term) => lines.has(term))
    const topic = query.focus.find((term) => lines.has(term))
    const job = /(?:^\.github\/workflows\/|\.timer$|\.cron$|crontab$)/.test(path)
    const reference =
      /(?:^|[._/-])(?:docs?|tests?|spec|fixtures?|examples?|mdx?|rst)(?:[._/-]|$)/i.test(path)
    const exact = Boolean(title) && !reference
    if (!title && !topic && (query.focus.length || lines.size < 2)) continue
    const first = title ?? topic ?? [...lines.keys()][0]!
    const named = normalize(path).includes(first)
    // A lone topic in an unrelated deployment manifest is not evidence of a job.
    if (!title && query.titles.size && ((!named && reference) || lines.size < 2)) continue
    if (
      !title &&
      query.weekly &&
      !job &&
      !['weekly', 'monday', 'google chat', 'telegram'].some((term) => {
        const evidence = lines.get(term)
        return evidence && Math.abs(evidence - lines.get(first)!) <= 60
      })
    )
      continue
    const terms = [first, ...[...lines.keys()].filter((term) => term !== first)]
      .filter(
        (term) =>
          !query.titles.has(term) || term.split(' ').every((word) => query.patterns.has(word)),
      )
      .slice(0, 8)
    const score =
      (exact ? 100 : title ? 35 : 0) +
      (job && lines.has('schedule') ? 18 : 0) +
      (preferred ? 5 : 0) +
      (named ? 8 : 0) +
      (lines.has('google chat') ? 6 : 0) +
      (lines.has('weekly') ? 5 : 0) +
      (lines.has('monday') ? 4 : 0) +
      (lines.has('schedule') ? 3 : 0) +
      terms.length -
      (reference ? 3 : 0)
    results.push({ repo: project.repo, sha, path, line: lines.get(first)!, terms, exact, score })
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 8)
}

async function inspect(project: Project, query: ReturnType<typeof queryFor>, signal: AbortSignal) {
  const { repo, path, ref = 'HEAD' } = project
  if (
    !isAbsolute(path) ||
    repo.length > 160 ||
    !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
    (!/^(?:HEAD|refs\/(?:heads|remotes|tags)\/[\w./-]+)$/.test(ref) && !shaPattern.test(ref)) ||
    ref.includes('..')
  )
    throw Error('Invalid project')
  const sha = (
    await git(path, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], signal)
  ).trim()
  if (!shaPattern.test(sha)) throw Error('Invalid revision')
  const grep = [
    'grep',
    '-I',
    '-i',
    '-F',
    '-z',
    '--threads=2',
    '--no-heading',
    '--no-break',
    '--no-color',
    '--no-column',
    '--no-textconv',
    '--no-recurse-submodules',
  ]
  // Narrow to the subject before checking schedules and delivery terms.
  // Keep both reads pinned to the same commit, never a moving branch.
  let paths = files
  if (query.focus.length) {
    const names = await git(
      path,
      [...grep, '-l', '-f', '-', sha, '--', ...files],
      signal,
      query.focus.join('\n') + '\n',
    )
    paths = names
      .split('\0')
      .map((name) => name.slice(sha.length + 1))
      .filter(safePath)
    if (!paths.length) return []
    if (paths.join(' ').length > 100000) throw Error('Subject too broad')
  }
  // Fixed strings on stdin. Even a malicious request cannot choose arguments,
  // expressions, paths or a revision. Only matches, never lines, reach Node.
  const matches = await git(
    path,
    [...grep, '-w', '-n', '-o', '-f', '-', sha, '--', ...paths],
    signal,
    [...query.patterns.keys()].join('\n') + '\n',
  )
  const byFile = new Map<string, Map<string, number>>()
  // With -z, records are SHA:path NUL line NUL literal LF. Parse the complete
  // path first so a filename containing a newline cannot forge a new record.
  for (const match of matches.matchAll(/([^\0]+)\0(\d+)\0([^\n]+)\n/gy)) {
    const file = match[1]!.slice(sha.length + 1)
    const term = query.patterns.get(match[3]!.toLowerCase())
    if (!term || !safePath(file)) continue
    const lines = byFile.get(file) ?? new Map<string, number>()
    if (!lines.has(term)) lines.set(term, Number(match[2]))
    if (query.titles.has(term)) {
      for (const word of term.split(' ')) {
        if (query.patterns.has(word) && !lines.has(word)) lines.set(word, Number(match[2]))
      }
    }
    byFile.set(file, lines)
  }
  return rank(project, sha, query, byFile)
}

export async function searchProjects(
  text: string,
  projects: readonly Project[],
  signal: AbortSignal,
): Promise<SearchResult> {
  signal.throwIfAborted()
  const candidates = projects.slice(0, 12)
  const query = queryFor(text, candidates)
  const ranked: Ranked[] = []
  let checked = 0
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)])
  if (!query.patterns.size) return { checked: 0, unavailable: 0, hits: [] }
  for (const project of candidates) {
    if (deadline.aborted) break
    try {
      ranked.push(...(await inspect(project, query, deadline)))
      checked++
    } catch {
      // Missing checkout, oversized result or timeout. Never expose Git errors.
      signal.throwIfAborted()
    }
  }
  signal.throwIfAborted()
  const hits = ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ score: _score, ...hit }) => hit)
  return { checked, unavailable: projects.length - checked, hits }
}
