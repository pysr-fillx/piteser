// Answer "does this endpoint exist, who can call it and what does it return"
// from registered Fastify routes at one commit. The host parses the source.
// The model receives methods, paths, guard names, field names and locations,
// never source lines, comments, string values or configuration.

export type ApiRoute = {
  route: string
  at: string
  guards: string[]
  returns?: string
  basis?: 'response schema' | 'handler' | 'handler branch'
  conditions?: string[]
  query?: {
    at: string
    integers: { name: string; minimum?: number; maximum?: number; default?: number }[]
  }
}
export type ApiInventory = {
  repo: string
  sha: string
  committed?: string
  reviewed?: true
  registered: number
  files: number
  // Registrations this reader could not follow. An empty match is only as
  // complete as these counts allow.
  gaps: { withheldFiles: number; unresolved: number }
  requested: Record<string, string[]>
  topics: Record<string, string[]>
  related?: string[]
  authentication?: { guard?: string; webClient?: string }
  routes: ApiRoute[]
  omitted?: number
}
export type ApiBrief = { paths: string[]; topics: string[] }
export type SourceReader = {
  names: () => Promise<string[]>
  entries: () => Promise<string[]>
  read: (paths: string[]) => Promise<Map<string, string>>
}

export function safeEndpoint(path: string) {
  return (
    path.length <= 180 &&
    !/^\/(?:home|Users|System|tmp|var|etc|opt|usr|private|Volumes)\//.test(path) &&
    !/(?:\.\.|\d{12}|[a-z0-9]{32}|xox[a-z]-|gh[a-z]_|github_pat_|(?:AKIA|ASIA)[A-Z0-9]{16})/i.test(
      path,
    )
  )
}

// Product areas people ask about by name. A brief can only add terms from
// this list, so names, addresses and keys in a message never become a query.
const areas: Record<string, string[]> = {
  rank: ['rank', 'ranks', 'ranking', 'rankings', 'leaderboard', 'leaderboards'],
  news: ['news', 'newsfeed', 'article', 'articles', 'story', 'stories'],
  events: ['event', 'events'],
  notifications: ['notification', 'notifications', 'inbox'],
  notices: ['notice', 'notices', 'announcement', 'announcements'],
  campaigns: ['campaign', 'campaigns'],
  portfolio: ['portfolio', 'portfolios'],
  balance: ['balance', 'balances'],
  payback: ['payback', 'paybacks'],
  pricing: ['pricing', 'price', 'prices'],
  watchlist: ['watchlist', 'watchlists'],
  onboarding: ['onboarding'],
  preferences: ['preference', 'preferences'],
  deposits: ['deposit', 'deposits'],
  withdrawals: ['withdrawal', 'withdrawals', 'withdraw'],
  claims: ['claim', 'claims'],
  wallets: ['wallet', 'wallets'],
  orders: ['order', 'orders'],
  trades: ['trade', 'trades'],
  referrals: ['referral', 'referrals', 'affiliate', 'affiliates'],
  support: ['support'],
}

const words = (text: string) =>
  text
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean)

export function apiBrief(text: string): ApiBrief | undefined {
  const clean = text.slice(0, 12000).replace(/https?:\/\/\S+|<[^>]*>/g, ' ')
  const paths = new Set<string>()
  // Slack briefs lose their code formatting. Require a leading slash after a
  // boundary so "and/or", dates and repository names are never endpoints.
  for (const [match] of clean.matchAll(
    /(?<![\w.:/~-])\/[a-z][\w-]*(?:\/(?:[:{]?[\w-]+}?|\*))*(?![\w/-]|\.\w)/gi,
  )) {
    if (safeEndpoint(match) && paths.size < 16) paths.add(match)
  }
  const asked =
    [...paths].some((path) => path.includes('/', 1)) ||
    /\b(?:endpoints?|api routes?|routes? exist)\b|\b(?:get|put|post|patch|delete|head|options)\s+\/[a-z]/i.test(
      clean,
    )
  if (!asked) return
  const mentioned = new Set(words(clean.replace(/(?<![\w.:/~-])\/[a-z][^\s,;]*/gi, ' ')))
  const topics = Object.keys(areas).filter((key) => areas[key]!.some((form) => mentioned.has(form)))
  return paths.size || topics.length ? { paths: [...paths], topics } : undefined
}

export function selectRoutes<T extends { path: string; method: string }>(
  brief: ApiBrief,
  all: T[],
) {
  const routes = all.filter((r) => !/^\/(?:admin|internal)(?:\/|$)/i.test(r.path))
  const selected = new Set<T>()
  const add = (matches: T[]) => {
    for (const match of matches) selected.add(match)
    return matches.slice(0, 64).map((r) => r.method + ' ' + r.path)
  }
  const requested: ApiInventory['requested'] = {}
  const topics: ApiInventory['topics'] = {}
  const related = new Set<T>()
  for (const path of brief.paths) {
    const base = path.replace(/\/\*$/, '').replace(/\{([\w-]+)\}/g, ':$1')
    const group = path.endsWith('/*')
    requested[path] = add(
      routes.filter((r) => r.path === base || (group && r.path.startsWith(base + '/'))),
    )
    if (!group) for (const r of routes) if (r.path.startsWith(base + '/')) related.add(r)
  }
  for (const topic of brief.topics) {
    const forms = new Set(areas[topic])
    topics[topic] = add(
      routes.filter((r) => words(r.path.replace(/:[\w-]+/g, '')).some((word) => forms.has(word))),
    )
  }
  // An announcement or a member popup isn't a notification feed.
  if (brief.topics.some((topic) => topic === 'news' || topic === 'notifications'))
    for (const r of routes)
      if (/\/(?:notices|announcements|member-popups)(?:\/|$)/.test(r.path)) related.add(r)
  const others = add([...related].filter((r) => !selected.has(r)))
  return {
    requested,
    topics,
    ...(others.length ? { related: others } : {}),
    selected: [...selected],
  }
}
