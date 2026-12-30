import { deadlineSignal } from '@piteser/core/deadlines'
import { execFile } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { apiBrief, type ApiInventory } from './api-brief.ts'
import { traceSources, type SourceTrace } from './trace-source.ts'

export type Project = { repo: string; path: string; aliases: string[]; ref?: string }
export type ProjectHit = {
  repo: string
  sha: string
  reviewed?: true
  path: string
  line?: number
  terms: string[]
  exact: boolean
}
type Overview = {
  repo: string
  sha: string
  reviewed?: true
  roots: string[]
  workflows: string[]
  sample?: { candidates: number; inspected: number }
}
export type SearchResult = {
  checked: number
  unavailable: number
  hits: ProjectHit[]
  overview?: Overview[]
  traces?: SourceTrace[]
  api?: ApiInventory[]
  // Commits named in the request that no local snapshot can confirm.
  unavailableRevisions?: string[]
}
type Ranked = ProjectHit & { score: number }

const run = promisify(execFile)
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const reviewedRef = /^refs\/piteser\/reviewed\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const extensions =
  'ts tsx js jsx mjs cjs mts py go rb rs java kt swift dart sh bash cs php sql vue svelte html css yml yaml toml tf timer service cron md mdx rst'.split(
    ' ',
  )
const files = extensions
  .map((ext) => '*.' + ext)
  .concat('Makefile', 'Dockerfile', 'Jenkinsfile', 'crontab')

// Use only committed blobs in this exact checkout. No parent discovery, external
// diff drivers, working tree filters, credential helpers or partial-clone fetches.
export async function git(
  path: string,
  args: string[],
  signal: AbortSignal,
  input = '',
  maxBuffer = 4 * 1024 * 1024,
  encoding: BufferEncoding = 'utf8',
) {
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
      encoding,
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer,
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

// Read many committed files in one process. Sizes in the batch protocol count
// bytes, so split the output before decoding it.
async function blobs(path: string, sha: string, names: string[], signal: AbortSignal) {
  const found = new Map<string, string>()
  const wanted = names.filter((name) => !/[\n\r]/.test(name)).slice(0, 400)
  if (!wanted.length) return found
  const output = await git(
    path,
    ['cat-file', '--batch'],
    signal,
    wanted.map((name) => sha + ':' + name + '\n').join(''),
    16 * 1024 * 1024,
    'latin1',
  )
  let offset = 0
  for (const name of wanted) {
    const end = output.indexOf('\n', offset)
    if (end < 0) break
    const header = /^[a-f0-9]+ (\w+) (\d+)$/.exec(output.slice(offset, end))
    offset = end + 1
    if (!header) continue
    const size = Number(header[2])
    if (header[1] === 'blob' && size <= 256 * 1024)
      found.set(name, Buffer.from(output.slice(offset, offset + size), 'latin1').toString('utf8'))
    offset += size + 1
  }
  return found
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

// Keep specialist code searches separate from the Slack decision vocabulary.
// Alias matches report only the canonical term, never surrounding source text.
const exchanges = ['coinbase', 'bybit', 'okx', 'toobit']
const engineering: Record<string, string[]> = {
  exchange: ['exchanges'],
  events: ['event'],
  commission: ['commissions'],
  settlement: ['settlements', 'settle', 'settled'],
  payout: ['payouts', 'paid'],
  rate: ['rates'],
  approval: ['approvals', 'approve', 'approved', 'proposal', 'proposed'],
  claim: ['claims', 'claimed'],
  payback: ['paybacks'],
  webhook: ['webhooks'],
  wallet: ['wallets'],
  deposits: ['deposit'],
  withdrawals: ['withdrawal'],
  balance: ['balances'],
  markets: ['market'],
  chart: ['charts', 'charting'],
  feed: ['feeds', 'datafeed', 'datafeeds', 'data feed', 'data feeds'],
  websocket: ['websockets'],
  deployment: ['deploy', 'deployments'],
  workflow: ['workflows'],
  ci: ['continuous integration', 'github actions', 'actions/checkout'],
  test: ['tests', 'testing'],
  release: ['releases'],
  alarms: ['alarm', 'cloudwatch'],
}
const paybackTopics = [
  'approval',
  'payout',
  'claim',
  'share',
  'settlement',
  'payback',
  'commission',
  'rate',
]
const specialistTopics = new Set([
  ...exchanges,
  ...Object.keys(engineering),
  'trading',
  'futures',
  ...topics,
])

function queryFor(text: string, projects: readonly Project[], specialist: boolean) {
  const vocabulary = specialist ? specialistTopics : topics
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
  // A deadline is not a schedule. "Due Monday" says nothing about a weekly job.
  if (
    specialist &&
    patterns.has('monday') &&
    !/\bmonday/.test(body.replace(/ (?:due|by|until|before|since)(?: on)? mondays?(?= )/g, ' '))
  )
    for (const [literal, term] of patterns) if (term === 'monday') patterns.delete(literal)
  const direct = specialist ? [...new Set(patterns.values())] : []
  const weekly = patterns.has('weekly') || patterns.has('monday')
  if (weekly) {
    if (specialist) add('weekly', synonyms.weekly)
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
      !words.some((word) => vocabulary.has(word)) ||
      words.some((word) => /^(?:key|secret|token|password|webhook|email|phone|user)$/.test(word))
    )
      continue
    titles.add(title)
    add(title)
    if (titles.size === 3) break
  }
  const subjects = new Set([...titles].flatMap((title) => title.split(' ')))
  const forms = (term: string) => (specialist ? (engineering[term] ?? []) : [])
  const focus = [...vocabulary]
    .filter((word) =>
      [word, ...forms(word)].some((form) => (subjects.size ? subjects.has(form) : mentions(form))),
    )
    .slice(0, 4)
  for (const term of focus) add(term, forms(term))
  // A Board handoff may preserve the job name but lose its quotation marks.
  // Extend only with adjacent words already known to the specialist.
  if (specialist && !titles.size) {
    for (const cadence of ['weekly', 'daily', 'monday']) {
      for (const topic of [...focus, 'report']) {
        const title = cadence + ' ' + topic
        if (mentions(title)) {
          titles.add(title)
          add(title)
        }
      }
    }
  }
  // In a large app, looking up every occurrence of "event" or "test" can
  // swamp a specific exchange request. Narrow to the named exchanges first.
  const named = focus.filter((term) => exchanges.includes(term))
  // Settlement modules often name their exchange only in the directory.
  // Expand only from fixed specialist vocabulary, never a pasted path or rate.
  const payback = named.length > 0 && focus.some((term) => paybackTopics.includes(term))
  const related: string[] = []
  if (payback) {
    for (const term of paybackTopics) add(term, forms(term))
    for (const name of named)
      related.push('*' + name + '-payback/*.ts', 'docs/adr/*-' + name + '-*.md')
  }
  const subjectsToSearch = named.length ? named : focus
  return {
    patterns,
    titles,
    direct,
    related,
    // Give the pricing, authorization, settlement and claim owners a place
    // in both the sampled paths and the final citations.
    owner: (path: string) =>
      payback &&
      named.some(
        (name) =>
          (path.includes('/' + name + '-payback/') &&
            /\/(?:cup(?:-offer)?|settle|statements|rate|approval|claims?)\.ts$/.test(path)) ||
          (path.startsWith('docs/adr/') &&
            path.includes('-' + name + '-') &&
            /-(?:settlement|payback|payout|rate|approval)\.md$/.test(path)),
      ),
    focus,
    specialist,
    narrow: specialist
      ? [...patterns.keys()].filter((key) => subjectsToSearch.includes(patterns.get(key)!))
      : focus,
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

export function safeSpecialistPath(path: string) {
  // Avoid minified vendor assets where one generated line can contain
  // thousands of incidental identifiers and obscure the application code.
  return (
    safePath(path) &&
    !/(?:ASIA[A-Z\d]{16}|\d{12})/i.test(path) &&
    !/(?:[.-][a-f\d]{8,}\.(?:m?js|css)$|(?:^|\/)(?:bundles\/|charting_library\/|public\/.*\.d\.ts$))/i.test(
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
    const owner = query.owner(path)
    // An approval or payment line is more useful here than the first
    // incidental occurrence of the exchange name (often just an import).
    const topic =
      (owner ? paybackTopics.find((term) => lines.has(term)) : undefined) ??
      (query.focus.length ? query.focus : query.direct).find((term) => lines.has(term))
    const job = /(?:^\.github\/workflows\/|\.timer$|\.cron$|crontab$)/.test(path)
    const reference =
      /(?:^|[._/-])(?:docs?|tests?|spec|fixtures?|examples?|mdx?|rst)(?:[._/-]|$)/i.test(path)
    const exact = Boolean(title) && !reference
    if (!title && !topic && (query.focus.length || lines.size < 2)) continue
    const first = title ?? topic ?? [...lines.keys()][0]!
    const named = owner || normalize(path).includes(first)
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
      (owner ? 72 : 0) +
      (exact ? 100 : title ? 35 : 0) +
      (query.specialist ? 16 * query.focus.filter((term) => lines.has(term)).length : 0) +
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
  // Specialists still need to link these candidates to a scheduler before
  // deciding which eight hits to return.
  return results.sort((a, b) => b.score - a.score).slice(0, query.specialist ? 64 : 8)
}

async function revision(project: Project, signal: AbortSignal, reviewed: boolean) {
  const { repo, path, ref = 'HEAD' } = project
  if (
    !isAbsolute(path) ||
    repo.length > 160 ||
    !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
    (!/^(?:HEAD|refs\/(?:heads|remotes|tags)\/[\w./-]+)$/.test(ref) &&
      !shaPattern.test(ref) &&
      !reviewed) ||
    ref.includes('..')
  )
    throw Error('Invalid project')
  const sha = (
    await git(path, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], signal)
  ).trim()
  if (!shaPattern.test(sha)) throw Error('Invalid revision')
  return sha
}

// A specialist still gets a useful map for requests without a known search
// topic. List only conventional roots and a few workflow paths at this commit.
async function overview(project: Project, sha: string, signal: AbortSignal): Promise<Overview> {
  const roots = [
    'apps',
    'packages',
    'src',
    'api',
    'backend',
    'frontend',
    'services',
    'scripts',
    'infra',
    'ops',
    'deploy',
    'docs',
    'tests',
    'README.md',
  ]
  const paths = (
    await git(
      project.path,
      ['ls-tree', '--name-only', '-z', sha, '--', ...roots, '.github/workflows/'],
      signal,
    )
  ).split('\0')
  return {
    repo: project.repo,
    sha,
    roots: roots.filter((root) => paths.includes(root)),
    workflows: paths
      .filter(
        (path) =>
          path.length <= 100 &&
          /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path) &&
          safeSpecialistPath(path),
      )
      .slice(0, 4),
  }
}

// Endpoint questions need the registered routes, not files that share a word.
// Only the primary refs describe the product's current API.
async function endpoints(
  text: string,
  projects: Project[],
  signal: AbortSignal,
): Promise<SearchResult | undefined> {
  const brief = apiBrief(text)
  if (!brief) return
  const { apiInventory } = await import('./api-inventory.ts')
  const mentions = (repo: string) =>
    new RegExp('(?<![\\w/-])' + repo.replace(/[.]/g, '\\.') + '(?![\\w/-])', 'i').test(text)
  const named = projects.filter((project) => mentions(project.repo))
  const targets = named.length ? named : projects
  const revisions = [
    ...new Set(
      text.match(/(?<![\w./-])(?=[a-f\d]*\d)(?=[a-f\d]*[a-f])[a-f\d]{7,40}(?![\w/-])/g) ?? [],
    ),
  ].slice(0, 4)
  // Resolve only operator-configured refs. A requested hash is never a Git argument.
  const selected = targets.filter((p) => !reviewedRef.test(p.ref ?? ''))
  if (revisions.length) selected.push(...targets.filter((p) => reviewedRef.test(p.ref ?? '')))
  const overviews: Overview[] = []
  const api: ApiInventory[] = []
  let checked = 0
  let skipped = 0
  let remaining = 100000
  for (const project of selected) {
    if (signal.aborted) break
    const { repo, path } = project
    try {
      const reviewed = reviewedRef.test(project.ref ?? '')
      const sha = await revision(project, signal, reviewed)
      if (reviewed && !revisions.some((prefix) => sha.startsWith(prefix))) {
        skipped++
        continue
      }
      const committed = (
        await git(path, ['show', '-s', '--no-show-signature', '--format=%cI', sha], signal)
      ).trim()
      const inventory = await apiInventory(
        {
          repo,
          sha,
          ...(reviewed ? { reviewed: true as const } : {}),
          ...(/^\d{4}-[\dT:+Z-]+$/.test(committed) ? { committed } : {}),
        },
        brief,
        {
          names: async () =>
            (await git(path, ['ls-tree', '-r', '-z', '--name-only', sha], signal)).split('\0'),
          entries: async () =>
            (
              await git(
                path,
                ['grep', '-I', '-l', '-z', '-E', '[Ff]astify *(<.*>)? *\\(', sha, '--'].concat(
                  ['ts', 'mts', 'js', 'mjs'].map((ext) => '*.' + ext),
                ),
                signal,
              )
            )
              .split('\0')
              .map((name) => name.slice(sha.length + 1)),
          read: (names) => blobs(path, sha, names, signal),
        },
        safeSpecialistPath,
        signal,
      )
      if (inventory) {
        const size = JSON.stringify(inventory).length
        if (size > remaining) continue
        remaining -= size
      }
      overviews.push({
        ...(await overview(project, sha, signal)),
        ...(reviewed ? { reviewed: true as const } : {}),
      })
      if (inventory) api.push(inventory)
      checked++
    } catch {
      // Same policy as a keyword search. Never expose Git errors.
    }
  }
  if (!api.length) return
  const missing = revisions.filter((name) => !api.some(({ sha }) => sha.startsWith(name)))
  return {
    checked,
    unavailable: selected.length - checked - skipped,
    hits: [],
    overview: overviews,
    api,
    ...(missing.length ? { unavailableRevisions: missing } : {}),
  }
}

async function inspect(
  project: Project,
  sha: string,
  query: ReturnType<typeof queryFor>,
  signal: AbortSignal,
  traces: SourceTrace[],
  snapshot?: Overview,
) {
  const { path } = project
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
  const allowed = query.specialist ? safeSpecialistPath : safePath
  const scheduled = query.weekly || query.patterns.has('schedule') || query.patterns.has('daily')
  // Match code identifiers such as publishCoinbaseEvents, but keep short
  // acronyms like CI on word boundaries.
  const boundary =
    query.specialist && query.focus.length && query.focus.every((term) => term.length >= 4)
      ? []
      : ['-w']
  async function matchingPaths(terms: string[], globs = files) {
    const names = await git(
      path,
      [...grep, ...(query.specialist ? boundary : []), '-l', '-f', '-', sha, '--', ...globs],
      signal,
      terms.join('\n') + '\n',
    )
    return names
      .split('\0')
      .map((name) => name.slice(sha.length + 1))
      .filter(allowed)
  }
  const byFile = new Map<string, Map<string, number>>()
  // With -z, records are SHA:path NUL line NUL literal LF. Parse the complete
  // path first so a filename containing a newline cannot forge a new record.
  function collect(matches: string) {
    for (const match of matches.matchAll(/([^\0]+)\0(\d+)\0([^\n]+)\n/gy)) {
      const file = match[1]!.slice(sha.length + 1)
      const term = query.patterns.get(match[3]!.toLowerCase())
      if (!term || !allowed(file)) continue
      const lines = byFile.get(file) ?? new Map<string, number>()
      if (!lines.has(term)) lines.set(term, Number(match[2]))
      if (query.titles.has(term)) {
        for (const word of term.split(' ')) {
          if (query.patterns.has(word) && !lines.has(word)) lines.set(word, Number(match[2]))
        }
      }
      byFile.set(file, lines)
    }
  }
  let paths = files
  if (query.focus.length || snapshot) {
    paths = await matchingPaths(query.narrow.length ? query.narrow : [...query.patterns.keys()])
    if (query.related.length) {
      const related = await matchingPaths([...query.patterns.keys()], query.related)
      paths = [...new Set([...paths, ...related.filter(query.owner)])]
    }
    if (!paths.length) return []
    // Broad terms can yield thousands of paths. Count matching topics via
    // filename-only scans before requesting line evidence for a bounded sample.
    // A file covering several topics outranks one with a suggestive name.
    const limit = 64
    if (snapshot && paths.length > limit) {
      const scores = new Map<string, number>()
      // An exact title is stronger than dozens of filenames sharing a broad
      // topic. Keep its actual line even if it follows many incidental hits.
      if (query.titles.size || scheduled) {
        const cadence = query.weekly
          ? ['weekly', 'monday']
          : [query.patterns.has('daily') ? 'daily' : 'schedule']
        const priority = query.titles.size ? query.titles : new Set(cadence)
        const terms = [...query.patterns.keys()].filter((key) =>
          priority.has(query.patterns.get(key)!),
        )
        collect(
          await git(
            path,
            [...grep, '-m', '1', '-n', '-o', '-f', '-', sha, '--', ...files],
            signal,
            terms.join('\n') + '\n',
          ),
        )
        for (const file of byFile.keys()) scores.set(file, /\.(?:mdx?|rst)$/.test(file) ? 50 : 100)
      }
      for (const topic of query.focus) {
        const terms = [...query.patterns.keys()].filter((key) => query.patterns.get(key) === topic)
        const matches = query.focus.length === 1 ? paths : await matchingPaths(terms)
        for (const name of matches) {
          const named = terms.some((term) => name.toLowerCase().includes(term))
          scores.set(name, (scores.get(name) ?? 0) + 8 + Number(named))
        }
      }
      for (const name of paths)
        if (query.owner(name)) scores.set(name, (scores.get(name) ?? 0) + 40)
      snapshot.sample = { candidates: paths.length, inspected: limit }
      paths = paths.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)).slice(0, limit)
      for (const file of byFile.keys()) if (!paths.includes(file)) byFile.delete(file)
    }
    if (paths.join(' ').length > 100000) throw Error('Subject too broad')
  }
  // Fixed strings on stdin. Even a malicious request cannot choose arguments,
  // expressions, paths or a revision. Only matches, never lines, reach Node.
  const matches = await git(
    path,
    [
      ...grep,
      ...boundary,
      ...(snapshot?.sample ? ['-m', '32'] : []),
      '-n',
      '-o',
      '-f',
      '-',
      sha,
      '--',
      ...paths,
    ],
    signal,
    [...query.patterns.keys()].join('\n') + '\n',
  )
  collect(matches)
  const ranked = rank(project, sha, query, byFile)
  if (snapshot?.reviewed) for (const item of ranked) item.reviewed = true
  if (snapshot && ranked.length && (query.titles.size || scheduled)) {
    const sources = ranked.filter((hit) =>
      query.titles.size
        ? hit.exact
        : !query.weekly || hit.terms.some((term) => term === 'weekly' || term === 'monday'),
    )
    if (!sources.length) return ranked
    const manifests = await matchingPaths(
      ['crons'],
      ['*wrangler.jsonc', '*wrangler.json', '*wrangler.toml'],
    )
    const linked = await traceSources(
      sources,
      manifests,
      query.titles,
      safeSpecialistPath,
      (file) => git(path, ['cat-file', 'blob', sha + ':' + file], signal, '', 128 * 1024),
      signal,
    )
    for (const item of ranked)
      if (linked.some((job) => item.path === job.source.path || item.path === job.entry.path))
        item.score += 150
    traces.push(...linked)
  }
  return ranked
}

export async function searchProjects(
  text: string,
  projects: readonly Project[],
  signal: AbortSignal,
  mode: 'mention' | 'specialist' = 'mention',
): Promise<SearchResult> {
  signal.throwIfAborted()
  const reviewed = (p: Project) => mode === 'specialist' && reviewedRef.test(p.ref ?? '')
  const candidates =
    mode === 'specialist'
      ? [
          ...projects.filter(reviewed).slice(0, 4),
          ...projects.filter((p) => !reviewed(p)).slice(0, 12),
        ]
      : projects.slice(0, 12)
  const query = queryFor(text, candidates, mode === 'specialist')
  const snapshots: Overview[] = []
  const ranked: Ranked[] = []
  const traces: SourceTrace[] = []
  let checked = 0
  const deadline = AbortSignal.any([signal, deadlineSignal(12000)])
  if (mode === 'specialist') {
    const result = await endpoints(text, candidates, deadline)
    signal.throwIfAborted()
    if (result) return result
  }
  if (mode === 'mention' && !query.patterns.size) return { checked: 0, unavailable: 0, hits: [] }
  for (const project of candidates) {
    if (deadline.aborted) break
    try {
      const sha = await revision(project, deadline, reviewed(project))
      const snapshot = mode === 'specialist' ? await overview(project, sha, deadline) : undefined
      if (snapshot && reviewed(project)) snapshot.reviewed = true
      if (snapshot) snapshots.push(snapshot)
      if (query.patterns.size)
        ranked.push(...(await inspect(project, sha, query, deadline, traces, snapshot)))
      checked++
    } catch {
      // Missing checkout, oversized result or timeout. Never expose Git errors.
      signal.throwIfAborted()
    }
  }
  signal.throwIfAborted()
  // Keep the best historical evidence without letting reviewed snapshots
  // consume the entire budget. With few primary matches, use every free slot.
  const compare = (a: Ranked, b: Ranked) =>
    b.score - a.score || Number(!!a.reviewed) - Number(!!b.reviewed)
  ranked.sort(compare)
  const primary = ranked.filter((hit) => !hit.reviewed).slice(0, 6)
  const hits = [...new Set([...primary, ...ranked])]
    .slice(0, 8)
    .sort(compare)
    .map(({ score: _score, ...hit }) => hit)
  return {
    checked,
    unavailable: projects.length - checked,
    hits,
    ...(mode === 'specialist' ? { overview: snapshots } : {}),
    ...(traces.length ? { traces: traces.slice(0, 4) } : {}),
  }
}
