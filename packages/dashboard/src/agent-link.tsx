import { Bot, ContactRound, MessageSquareReply, Network } from 'lucide-react'
import type { WorkAgent } from '@piteser/core/operations/work'
import { href } from './api.ts'

const roles = {
  coordinator: Network,
  specialist: Bot,
  assignee: ContactRound,
  responder: MessageSquareReply,
}

export function AgentLink({ agent }: { agent: WorkAgent }) {
  const { id, name, role } = agent
  const Icon = roles[role]
  return (
    <a
      href={href('agents', { id })}
      title={name + ' · ' + role}
      className="inline-flex min-w-0 items-center gap-1 text-xs text-primary hover:underline"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="wrap-anywhere">{name}</span>
      <span className="sr-only"> · {role}</span>
    </a>
  )
}
