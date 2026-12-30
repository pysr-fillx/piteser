import { Activity, Bot, Cable, CircleCheck, ShieldCheck, Workflow, Wrench } from 'lucide-react'
import { z } from 'zod'

export const section = z.enum([
  'agents',
  'automations',
  'activity',
  'connections',
  'tools',
  'access',
  'approvals',
])
export type Section = z.infer<typeof section>
export const sections = {
  agents: { title: 'Agents', icon: Bot },
  automations: { title: 'Automations', icon: Workflow },
  activity: { title: 'Activity', icon: Activity },
  connections: { title: 'Integrations', icon: Cable },
  tools: { title: 'Tools', icon: Wrench },
  access: { title: 'Access', icon: ShieldCheck },
  approvals: { title: 'Approvals', icon: CircleCheck },
}
export function isSection(value: string): value is Section {
  return Object.hasOwn(sections, value)
}
