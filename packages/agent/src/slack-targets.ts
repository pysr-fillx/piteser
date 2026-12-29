import { lstatSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { slackVerificationTarget, type SlackVerificationTarget } from '@piteser/core'
import { z } from 'zod'

export type SlackTargetSelector = {
  (project: string, text: string, createdAt: number): SlackVerificationTarget | undefined
  // For reviewed, structured workflows only. Never pass this list to models.
  reports?: () => SlackReportRule[]
}

const approval = slackVerificationTarget.omit({ date: true }).extend({
  project: z.enum(['cashmine', 'fillx']),
})
const settings = z.array(approval).max(32)
export type SlackReportRule = z.infer<typeof approval>

const months =
  'january february march april may june july august september october november december'.split(' ')
const weekdays = 'sunday monday tuesday wednesday thursday friday saturday'.split(' ')
function alternatives(names: string[]) {
  return names.flatMap((name) => [name, name.slice(0, 3)]).join('|')
}
const dates = new RegExp(
  String.raw`\b(?:(${alternatives(weekdays)}),?[ \t]+)?` +
    String.raw`(?:(\d{4}-\d{1,2}-\d{1,2})|(${alternatives(months)}|sept)\.?[ \t]+(\d+)(?:(?:,[ \t]*|[ \t]+)(\d+))?)\b`,
  'gi',
)
const range = /^\s*(?:[-/–—]|to|through|or|and)\s*\d{1,2}\b/i

// A replay should check the same day, even after New Year's. Use the approved
// channel's calendar and the post creation time, never the machine's clock.
function deliveryDate(text: string, local: number) {
  const year = new Date(local).getUTCFullYear()
  if (!Number.isFinite(year)) return
  let selected: string | undefined
  for (const match of text.matchAll(dates)) {
    // A shorthand range such as Dec 28–30 is not a single delivery day.
    if (range.test(text.slice(match.index + match[0].length))) return
    const [, weekday, iso, month, day, explicitYear] = match
    let candidate = iso
    if (!candidate && month && day) {
      const m = months.findIndex((name) => name.startsWith(month.toLowerCase()))
      const distance = (y: number) => Math.abs(Date.UTC(y, m, Number(day)) - local)
      const nearest = [year, year - 1, year + 1].sort((a, b) => distance(a) - distance(b))[0]
      candidate = [
        explicitYear ?? nearest,
        String(m + 1).padStart(2, '0'),
        day.padStart(2, '0'),
      ].join('-')
    }
    if (!candidate || !slackVerificationTarget.shape.date.safeParse(candidate).success) return
    if (weekday && !weekdays[new Date(candidate).getUTCDay()]?.startsWith(weekday.toLowerCase()))
      return
    if (selected && selected !== candidate) return
    selected = candidate
  }
  return selected
}

function matches(text: string, item: z.infer<typeof approval>) {
  const title = item.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!new RegExp('(?<![\\p{L}\\p{N}_-])' + title + '(?![\\p{L}\\p{N}_-])', 'iu').test(text))
    return false
  const channels =
    /<#([CG][A-Z0-9]+)(?:\|([a-z0-9_-]+))?>|(?:^|[\s("'`*])#([a-z0-9_-]+)(?![\p{L}\p{N}_-])/gu
  let found = false
  for (const [, id, label, name] of text.matchAll(channels)) {
    if (id && id !== item.channelId) return false
    if ((name || label) && (name || label) !== item.channel) return false
    found = true
  }
  return found
}

function readRules(file: string) {
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 16384 || info.mode & 0o077 || info.uid !== process.getuid?.())
      throw new Error()
    return settings.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('Slack verification disabled. Check the approval file and its permissions.')
  }
}

// Only a unique server-side approval supplies the channel and sender IDs.
export function readSlackTargets(file: string): SlackTargetSelector | undefined {
  const rules = readRules(file)
  if (!rules) return
  const select: SlackTargetSelector = (project, text, createdAt) => {
    const targets = rules.filter((rule) => rule.project === project && matches(text, rule))
    if (targets.length !== 1) return
    const { project: _project, ...target } = targets[0]!
    const date = deliveryDate(text, createdAt + target.offsetMinutes * 60000)
    if (date) return { ...target, date }
  }
  // A changed or removed approval file invalidates pending workflow reviews.
  // New permissions take effect only after an operator restarts the host.
  select.reports = () => (isDeepStrictEqual(rules, readRules(file)) ? rules : [])
  return select
}
