import { posix } from 'node:path'
import type { ProjectHit } from './project-search.ts'

type Location = { path: string; line: number }
export type SourceTrace = Pick<ProjectHit, 'repo' | 'sha' | 'reviewed'> & {
  runtime: 'Cloudflare Worker'
  service: string
  cron: string
  manifest: Location
  entry: Location
  source: Location
  delivery?: Location & { method: string }
}

const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length
const blank = (text: string) => text.replace(/[^\n]/g, ' ')
// Preserve offsets for citations and keep braces, URLs and comments in strings
// from being treated as code. No checkout parser, dependencies or scripts run.
const tokens =
  /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g
const uncomment = (text: string) =>
  text.replace(tokens, (token) => (token.startsWith('/') ? blank(token) : token))

function config(path: string, text: string) {
  if (path.endsWith('.toml')) {
    // Only support literal top-level settings and the default triggers table.
    const root = text.split(/^\s*\[/m)[0]!
    const triggers = /^\s*\[triggers\]\s*$/m.exec(text)
    if (!triggers) return
    const start = triggers.index + triggers[0].length
    const table = text.slice(start).split(/^\s*\[/m)[0]!
    const cron = /^\s*crons\s*=\s*\[\s*["']([^"'\n]+)["']\s*,?\s*\]/m.exec(table)
    if (!cron) return
    return {
      name: /^\s*name\s*=\s*["']([^"'\n]+)["']/m.exec(root)?.[1],
      main: /^\s*main\s*=\s*["']([^"'\n]+)["']/m.exec(root)?.[1],
      cron: cron[1],
      line: lineAt(text, start + table.indexOf('crons')),
    }
  }
  const json = uncomment(text).replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (value) =>
    value === ',' ? '' : value,
  )
  const data = JSON.parse(json)
  const crons = data?.triggers?.crons
  if (!Array.isArray(crons) || crons.length !== 1) return
  return {
    name: data.name,
    main: data.main,
    cron: crons[0],
    line: lineAt(json, json.search(/"crons"\s*:/)),
  }
}

// Only surface simple numeric schedules and standard day-of-week names.
const schedule = /^(?:[0-9*/,-]{1,8} ){4}(?:[0-9*/,-]{1,8}|SUN|MON|TUE|WED|THU|FRI|SAT)$/
const codePath = /\.[cm]?[jt]s$/
const reference = /(?:^|[._/-])(?:docs?|tests?|spec|fixtures?|examples?)(?:[._/-]|$)/i

type Body = { path: string; text: string; start: number; end: number }
function body(path: string, text: string, signature: RegExp) {
  const code = text.replace(tokens, blank)
  const match = signature.exec(code)
  if (!match) return
  const start = match.index + match[0].length
  let depth = 1
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth++
    if (code[i] === '}' && --depth === 0) return { path, text, start, end: i }
  }
}

// A hit in a shared module can belong to another export or a comment.
// Locate the requested term inside the specific function we followed.
function sourceIn({ path, text, start, end }: Body, hits: ProjectHit[], titles: Set<string>) {
  const hit = hits.find((item) => item.path === path)
  if (!hit) return
  const code = text.slice(start, end).toLowerCase()
  for (const term of titles.size ? titles : hit.terms.slice(0, 1)) {
    for (const literal of [term, term.replaceAll(' ', '-'), term.replaceAll(' ', '_')]) {
      const index = code.indexOf(literal)
      if (index >= 0) return { path, line: lineAt(text, start + index) }
    }
  }
}

// Match an API in the scheduled function or a helper it calls, never in the
// rest of a shared module (e.g. the Worker's unrelated inbound chat handler).
const transports = [
  [
    'Slack chat.postMessage',
    /https:\/\/slack\.com\/api\/chat\.postMessage\b|\.chat\.postMessage\s*\(/,
  ],
  ['Slack webhook', /https:\/\/hooks\.slack\.com\/services\//],
  ['Google Chat API', /https:\/\/chat\.googleapis\.com\/v1\/spaces\//],
  ['Telegram sendMessage', /https:\/\/api\.telegram\.org\/bot[^\s'"`]+\/sendMessage\b/],
] as const

function delivery({ path, text, start, end }: Body) {
  const code = text.slice(start, end)
  const matches = []
  for (const [method, pattern] of transports) {
    const index = code.search(pattern)
    if (index < 0) continue
    // A URL constant or reminder to a developer is not a call.
    if (
      code[index] !== '.' &&
      !/\w*(?:fetch|request|post|send)\w*\s*\(\s*['"`]$/i.test(
        code.slice(Math.max(0, index - 100), index),
      )
    )
      continue
    matches.push({ method, path, line: lineAt(text, start + index) })
  }
  return matches
}

// Trace one static hop from a scheduled handler to named, directly called local
// exports. Never follow arbitrary module paths, parent directories or aliases.
async function helpers(handler: Body, read: (path: string) => Promise<string>) {
  const { path, text, start, end } = handler
  const calls = new Set(
    [
      ...text
        .slice(start, end)
        .replace(tokens, blank)
        .matchAll(/(?<![\w$.])([A-Za-z_]\w{0,63})\s*\(/g),
    ].map((m) => m[1]),
  )
  const imports = /^\s*import\s*\{([^}]+)\}\s*from\s*['"]\.\/([\w./-]+)['"]/gm
  const found: Body[] = []
  for (const [, names, file] of text.matchAll(imports)) {
    const selected = names!
      .split(',')
      .map((name) => name.trim())
      .filter((name) => calls.has(name))
    if (!selected.length || !codePath.test(file!) || file!.includes('..')) continue
    const local = posix.join(posix.dirname(path), file!)
    const source = uncomment(await read(local))
    for (const name of selected.slice(0, 8)) {
      const helper = body(
        local,
        source,
        new RegExp('\\bexport\\s+(?:async\\s+)?function\\s+' + name + '\\s*\\([^\\n]*?\\)\\s*\\{'),
      )
      if (helper) found.push(helper)
    }
  }
  return found
}

// Commit-local, bounded evidence only. The model sees validated facts and
// locations, never source, arbitrary settings, webhook URLs or Git errors.
export async function traceSources(
  hits: ProjectHit[],
  manifests: string[],
  titles: Set<string>,
  allowed: (path: string) => boolean,
  blob: (path: string) => Promise<string>,
  signal: AbortSignal,
) {
  const traces: SourceTrace[] = []
  const sources = hits.filter((hit) => codePath.test(hit.path) && !reference.test(hit.path))
  if (!sources.length) return traces
  let remaining = 24
  async function read(path: string) {
    if (!allowed(path) || reference.test(path) || remaining-- <= 0) return ''
    try {
      return await blob(path)
    } catch {
      signal.throwIfAborted()
      return ''
    }
  }
  for (const path of manifests) {
    if (remaining <= 0 || traces.length === 4) break
    if (!/(?:^|\/)wrangler\.(?:jsonc?|toml)$/.test(path)) continue
    const folder = posix.dirname(path)
    const candidates = sources.filter((s) => folder === '.' || s.path.startsWith(folder + '/'))
    if (!candidates.length) continue
    let manifest
    try {
      manifest = config(path, await read(path))
    } catch {
      signal.throwIfAborted()
      continue
    }
    if (!manifest) continue
    const { name, main, cron, line } = manifest
    if (
      typeof name !== 'string' ||
      !/^[a-z][a-z0-9-]{1,62}$/.test(name) ||
      !allowed(name) ||
      typeof cron !== 'string' ||
      !schedule.test(cron) ||
      typeof main !== 'string' ||
      !codePath.test(main) ||
      !allowed(main.replace(/^\.\//, ''))
    )
      continue
    const entry = posix.join(folder, main)
    const code = uncomment(await read(entry))
    const handler = body(entry, code, /\b(?:async\s+)?scheduled\s*\([^)]*\)\s*\{/)
    if (!handler) continue
    const called = await helpers(handler, read)
    const bodies = [handler, ...called]
    const source = bodies.map((part) => sourceIn(part, candidates, titles)).find(Boolean)
    if (!source) continue
    const { repo, sha, reviewed } = candidates[0]!
    const methods = bodies.flatMap(delivery)
    traces.push({
      repo,
      sha,
      ...(reviewed ? { reviewed } : {}),
      runtime: 'Cloudflare Worker',
      service: name,
      cron,
      manifest: { path, line },
      entry: { path: entry, line: lineAt(code, handler.start) },
      source,
      ...(methods.length === 1 ? { delivery: methods[0]! } : {}),
    })
  }
  return traces
}
