import { Activity, Bot, Cable, ShieldCheck, Wrench } from 'lucide-react'
import { z } from 'zod'

export const section = z.enum(['agents', 'activity', 'connections', 'tools', 'access'])
export type Section = z.infer<typeof section>
export const sections = {
  agents: { title: 'Agents', icon: Bot },
  activity: { title: 'Activity', icon: Activity },
  connections: { title: 'Integrations', icon: Cable },
  tools: { title: 'Tools', icon: Wrench },
  access: { title: 'Access', icon: ShieldCheck },
}
export function isSection(value: string): value is Section {
  return Object.hasOwn(sections, value)
}
