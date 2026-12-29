import { z } from 'zod'
import type { Bot } from './contracts.ts'
import { specialistProject } from './specialists.ts'

// Project labels organize the owner's work. Only the configured specialist
// identities and host rules can authorize access to repositories or tools.
export const projectKey = z.enum(['cashmine', 'fillx', 'nep2', 'fanvo'])
export type ProjectKey = z.infer<typeof projectKey>
export const projectNames: Record<ProjectKey, string> = {
  cashmine: 'CashMine',
  fillx: 'FillX',
  nep2: 'NEP2',
  fanvo: 'Fanvo',
}

// No free-form agent identities, repository names or connector settings enter
// the authorization path. A profile can only narrow the generalist roster.
const profileFields = {
  id: projectKey,
  brief: z.string().trim().max(2400),
  generalists: z
    .array(z.string().min(1).max(160))
    .max(24)
    .refine((ids) => new Set(ids).size === ids.length),
}
export const projectProfile = z.strictObject({ ...profileFields, version: z.uuid() })
export type ProjectProfile = z.infer<typeof projectProfile>
export const projectVersion = z.union([z.literal('initial'), z.uuid()])
export const projectUpdate = z.strictObject({
  type: z.literal('project.update'),
  ...profileFields,
  expectedVersion: projectVersion,
})

export function projectMembers(project: ProjectKey, bots: Bot[], profiles?: ProjectProfile[]) {
  const profile = profiles?.find((p) => p.id === project)
  return bots.filter((bot) => {
    if (bot.coordinator) return true
    const scope = specialistProject(bot.id)
    return scope ? scope === project : !profile || profile.generalists.includes(bot.id)
  })
}

// A single identifiable project can be used for grouping an existing report.
// Never use this inference to select model context or grant a capability.
export function teamProject(ids: string[]) {
  const keys = new Set(ids.map(specialistProject).filter((key) => key !== undefined))
  return keys.size === 1 ? [...keys][0] : undefined
}
