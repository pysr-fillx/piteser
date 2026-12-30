import { deadlineSignal } from '@piteser/core/deadlines'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { z } from 'zod'
import { checkText } from './patch-workspaces.ts'

const repo = 'Cashmine-ai/cashmine'
const base = 'repos/' + repo
const web = 'https://github.com/' + repo
const policyPath = 'docs/adr/0239-coinbase-report-settlement.md'
const run = promisify(execFile)
type ReadGithub = (endpoint: string, signal: AbortSignal) => Promise<unknown>

// Keep the listener's other credentials and arbitrary CLI configuration out of the child.
const readGithub: ReadGithub = async (endpoint, signal) => {
  const token = process.env.PITESER_GITHUB_TOKEN?.trim()
  const command = run('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], {
    cwd: homedir(),
    env: {
      HOME: homedir(),
      PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      ...(token ? { GH_TOKEN: token } : {}),
    },
    signal,
    timeout: 7000,
    killSignal: 'SIGKILL',
    maxBuffer: 512 * 1024,
  })
  command.child.stdin?.end()
  return JSON.parse((await command).stdout)
}

const issue = z.object({
  number: z.int().positive(),
  title: z.string(),
  html_url: z.string(),
  updated_at: z.iso.datetime(),
  state: z.enum(['open', 'closed']),
  pull_request: z.object({ merged_at: z.iso.datetime().nullish() }).optional(),
})

type Item = {
  number: number
  kind: 'pull' | 'issue'
  title?: string
  url: string
  updatedAt: string
  state: 'open' | 'closed' | 'merged'
  mergedAt?: string
}

function item(value: unknown, expected?: number): Item {
  const row = issue.parse(value)
  const kind = row.pull_request ? 'pull' : 'issue'
  const url = web + (row.pull_request ? '/pull/' : '/issues/') + row.number
  if ((expected && row.number !== expected) || row.html_url.toLowerCase() !== url.toLowerCase())
    throw new Error('Wrong GitHub result')
  const mergedAt = row.pull_request?.merged_at
  if (mergedAt && row.state !== 'closed') throw new Error('Invalid merge state')
  const title = row.title.normalize('NFKC')
  // Titles are untrusted metadata. Keep useful links even when a title is unsafe to quote.
  const result: Item = {
    number: row.number,
    kind,
    url,
    updatedAt: row.updated_at,
    state: mergedAt ? 'merged' : row.state,
    ...(mergedAt ? { mergedAt } : {}),
  }
  if (
    title.length > 220 ||
    /[\p{Cc}\p{Cf}<>@`\\]|:\/\/|\d{12}|[a-z0-9_-]{32}|\b(?:bearer|token|secret|password|api[_ -]?key)\s*[:= ]/iu.test(
      title,
    )
  )
    return result
  try {
    checkText(title)
    return { ...result, title }
  } catch {
    return result
  }
}

const main = z.object({
  object: z.object({ type: z.literal('commit'), sha: z.string().regex(/^[a-f0-9]{40}$/) }),
})
const document = z.object({
  path: z.literal(policyPath),
  encoding: z.literal('base64'),
  content: z
    .string()
    .max(256 * 1024)
    .regex(/^[A-Za-z0-9+/=\r\n]+$/),
})

// A policy example never establishes the applied production rate or a paid claim.
// Return only recognized facts from this specific document, pinned to today's main.
async function cupPolicy(read: ReadGithub, signal: AbortSignal) {
  const { sha } = main.parse(await read(base + '/git/ref/heads/main', signal)).object
  const file = document.parse(await read(base + '/contents/' + policyPath + '?ref=' + sha, signal))
  const body = Buffer.from(file.content, 'base64').toString('utf8').replace(/\s+/g, ' ')
  const example =
    /For example, if the approved share is (\d{1,3}(?:\.\d{1,6})?)%, a (\d+(?:\.\d+)?) USD fee with (\d+(?:\.\d+)?) USD of commission earns (\d+(?:\.\d+)?) USDC\. At a (\d+(?:\.\d+)?) USD reference fee that example saves (\d{1,3}(?:\.\d{1,6})?)%\./.exec(
      body,
    )
  const minimum =
    /Keep the executed-root claim path and (\d{1,6}) USDC minimum per exchange\. Coinbase credit accumulates below the minimum\./.exec(
      body,
    )
  if (!example || example[0].length > 250) throw new Error('Unrecognized settlement example')
  // Cross-check the two percentages in the document before reporting them.
  // Use fixed decimal units for the example only. Never price a member here.
  const units = (s: string) => {
    if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(s)) throw new Error('Unsupported example precision')
    const [whole, fraction = ''] = s.split('.')
    return BigInt(whole + fraction.padEnd(6, '0'))
  }
  const share = units(example[1]!)
  const charged = units(example[2]!)
  const commission = units(example[3]!)
  const payback = units(example[4]!)
  const standard = units(example[5]!)
  const savings = units(example[6]!)
  if (
    !share ||
    share > 100_000_000n ||
    !commission ||
    !standard ||
    !charged ||
    payback > charged ||
    savings > 100_000_000n ||
    (commission * share) / 100_000_000n !== payback ||
    (((standard - charged + payback) * 10000n + standard / 2n) / standard) * 10000n !== savings
  )
    throw new Error('Inconsistent policy example')
  return {
    url: web + '/blob/' + sha + '/' + policyPath,
    ...(minimum ? { minimumUsdcPerExchange: minimum[1] } : {}),
    example: {
      commissionSharePercent: example[1],
      chargedFeeUsd: example[2],
      eligibleCommissionUsd: example[3],
      paybackUsdc: example[4],
      standardFeeUsd: example[5],
      totalSavingsPercent: example[6],
    },
  }
}

export type MaintainerGithubEvidence = {
  repo: string
  checkedAt: string
  status: 'unsupported' | 'unavailable' | 'ok' | 'no_match'
  items: Item[]
  policy?: Awaited<ReturnType<typeof cupPolicy>>
  searchUnavailable?: boolean
  policyUnavailable?: boolean
}

const topics = [
  'coinbase',
  'binance',
  'okx',
  'bybit',
  'gate',
  'toobit',
  'orangex',
  'payback',
  'settlement',
  'commission',
  'payout',
  'claim',
  'merkle',
  'oauth',
  'dashboard',
  'wallet',
  'deployment',
  'analytics',
  'referral',
  'admin',
]

export function isCupQuestion(text: string) {
  return (
    /\bcoinbase\b/i.test(text) &&
    /\b(?:cup|paybacks?|pay[ -]?outs?|cashback|rebates?|rates?(?![ -]?limit)|paid|settle(?:d|ments?)?|claims?|commissions?)\b/i.test(
      text,
    )
  )
}

export async function maintainerGithub(
  text: string,
  signal: AbortSignal,
  read: ReadGithub = readGithub,
): Promise<MaintainerGithubEvidence> {
  signal.throwIfAborted()
  const checkedAt = new Date().toISOString()
  const summary = { repo, checkedAt, items: [] as Item[] }
  const brief = text.slice(0, 16000).toLowerCase()
  // No raw brief, search qualifiers, URL, or user-chosen repository goes to GitHub.
  const numbers = [
    ...new Set(
      Array.from(
        brief.matchAll(
          /(?:^|\s|\()(?:#|(?:pr|pull request|issue)\s*(?:#\s*)?|https:\/\/github\.com\/cashmine-ai\/cashmine\/(?:pull|issues)\/)([1-9]\d{0,6})\b/g,
        ),
        (m) => Number(m[1]),
      ),
    ),
  ].slice(0, 3)
  const topic = topics.find((word) => new RegExp('\\b' + word + 's?\\b').test(brief))
  const cup = isCupQuestion(brief)
  if (!topic && !numbers.length && !/\bgithub\b(?!\.)/.test(brief))
    return { ...summary, status: 'unsupported' as const }
  const deadline = AbortSignal.any([signal, deadlineSignal(10000)])
  const query = new URLSearchParams({
    q: [
      'repo:' + repo,
      'is:pr is:merged',
      topic && 'in:title,body',
      topic,
      cup ? '"Champions Cup"' : '',
    ]
      .filter(Boolean)
      .join(' '),
    per_page: '5',
  })
  async function matching() {
    if (numbers.length)
      return Promise.all(
        numbers.map(async (n) => item(await read(base + '/issues/' + n, deadline), n)),
      )
    const data = z
      .object({ incomplete_results: z.literal(false), items: z.array(z.unknown()).max(5) })
      .parse(await read('search/issues?' + query, deadline))
    return data.items.map((value) => item(value)).filter((hit) => hit.state === 'merged')
  }
  const [matches, terms] = await Promise.allSettled([
    matching(),
    cup ? cupPolicy(read, deadline) : Promise.resolve(undefined),
  ])
  signal.throwIfAborted()
  const items = matches.status === 'fulfilled' ? matches.value : summary.items
  const policy = terms.status === 'fulfilled' ? terms.value : undefined
  const status =
    items.length || policy
      ? 'ok'
      : matches.status === 'rejected' || terms.status === 'rejected'
        ? 'unavailable'
        : 'no_match'
  return {
    ...summary,
    items,
    status,
    ...(policy ? { policy } : {}),
    ...(matches.status === 'rejected' ? { searchUnavailable: true } : {}),
    ...(terms.status === 'rejected' ? { policyUnavailable: true } : {}),
  }
}
