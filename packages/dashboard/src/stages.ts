import { Cpu, Inbox, Route, Send } from 'lucide-react'

export const stages = {
  intake: {
    label: 'Intake',
    Icon: Inbox,
    stripe: 'bg-blue-500',
    color: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
  },
  routing: {
    label: 'Routing',
    Icon: Route,
    stripe: 'bg-violet-500',
    color: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  },
  execution: {
    label: 'Execution',
    Icon: Cpu,
    stripe: 'bg-primary',
    color: 'bg-primary/10 text-primary',
  },
  delivery: {
    label: 'Delivery',
    Icon: Send,
    stripe: 'bg-amber-500',
    color: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
  },
}
