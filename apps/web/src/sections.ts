import { Activity, Bot, ShieldCheck } from 'lucide-react'
import { z } from 'zod'

export const section = z.enum(['agents', 'activity', 'access'])
export type Section = z.infer<typeof section>
export const sections = {
  agents: { title: 'Agents', icon: Bot },
  activity: { title: 'Activity', icon: Activity },
  access: { title: 'Access', icon: ShieldCheck },
}
export function isSection(value: string): value is Section {
  return Object.hasOwn(sections, value)
}
