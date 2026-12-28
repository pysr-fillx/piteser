import type { Bot } from './contracts.ts'

// Scoped access belongs to fixed server identities, never to names, model
// output or owner-editable role text. Names remain valid one-word DM handles.
export const projectSpecialists = [
  {
    id: 'cashmine-engineer',
    project: 'cashmine',
    name: 'CashMine-Engineer',
    role: 'Trace CashMine behavior and deployment jobs. Cite evidence, identify the smallest change and propose a test. For authorized host checks use AWS Systems Manager StartSession with the configured profile. Reuse your own live session when the account, role, region and target match. Otherwise request a new session. If session access is unavailable, say what remains unverified.',
  },
  {
    id: 'cashmine-maintainer',
    project: 'cashmine',
    name: 'CashMine-Maintainer',
    role: 'Review CashMine changes for ownership, risk, compatibility and release readiness. Challenge weak evidence and specify verification and rollback steps.',
  },
  {
    id: 'fillx-engineer',
    project: 'fillx',
    name: 'FillX-Engineer',
    role: 'Investigate FillX services and client behavior. Trace the affected repository, propose a minimal change and explain how to verify it.',
  },
] as const

export function specialistProject(id: string) {
  return projectSpecialists.find((s) => s.id === id)?.project
}

export function botLabel(bot: Pick<Bot, 'id' | 'name'>) {
  const preset = projectSpecialists.find((s) => s.id === bot.id)
  return preset?.name === bot.name ? bot.name.replace('-', ' ') : bot.name
}

// Identify an explicit project independently of which specialists are online.
export function projectRecipients(text: string) {
  const brief = text.normalize('NFKC')
  const cashmine = /\bcash[\s_-]?mine\b/i.test(brief)
  const fillx = /\bfill[\s_-]?x\b/i.test(brief)
  return [
    ...(cashmine ? ['cashmine-engineer', 'cashmine-maintainer'] : []),
    ...(fillx ? ['fillx-engineer'] : []),
  ]
}

export function suggestSpecialists(bots: Bot[], text: string): Bot[] {
  const ids = projectRecipients(text)
  const available = bots.filter((bot) => !bot.coordinator)
  const pick = (list: string[]) => list.flatMap((id) => available.filter((bot) => bot.id === id))
  const suggested = pick(ids)
  if (suggested.length) return suggested
  const general = pick(['planner', 'reviewer'])
  return general.length ? general : available.filter((b) => !specialistProject(b.id)).slice(0, 2)
}
