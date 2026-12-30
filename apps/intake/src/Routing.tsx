import { projectNames } from '@piteser/core'
import type { ContextSource, IntakeRef, IntakeRouting } from '@piteser/core/operations/intake'
import { Badge, href, SourceIcon } from '@piteser/dashboard'
import { ArrowUpRight, Folder, GitBranch, History, Link2Off } from 'lucide-react'
import { roles, Time } from './Source.tsx'

const decisions = {
  create: 'New work',
  continue: 'Continued work',
  split: 'Separate work',
  hold: 'Held for review',
  unknown: 'Routing unknown',
}
const reasons = {
  root: 'This message started the thread.',
  'missing-root': 'No earlier work was available when this reply arrived.',
  explicit: 'The sender asked to start separate work.',
  project: 'The project changed within the thread.',
  thread: 'No separate request or project change was detected in this thread.',
  'context-limit': 'The earlier messages exceeded the context limit.',
  unavailable: 'The earlier context could not be verified.',
}
const scope = {
  message: 'this message',
  context: 'earlier messages',
  channel: 'the channel',
  assignment: 'the assignment',
}

type Select = (ref: IntakeRef) => void

function ContextLink({ source, select }: { source: ContextSource; select: Select }) {
  if (source.kind !== 'receipt') {
    const historical = source.kind === 'history'
    const Icon = historical ? History : Link2Off
    return (
      <span className="flex min-h-8 items-center gap-1.5 rounded-md bg-muted/65 px-2 py-1">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {historical ? 'Slack history only · No local receipt' : 'Earlier receipt unavailable'}
      </span>
    )
  }
  return (
    <a
      className="flex min-h-8 flex-wrap items-center gap-x-1.5 rounded-md border bg-card px-2 py-1 text-primary hover:bg-muted focus-visible:-outline-offset-2"
      href={href('intake', source.ref)}
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        select(source.ref)
      }}
    >
      <SourceIcon source="slack" className="size-3.5" />
      <span>
        {roles[source.role]} · #{source.position}
      </span>
      <Time at={source.at} />
      <ArrowUpRight aria-hidden className="size-3" />
    </a>
  )
}

export function Routing({ routing, select }: { routing: IntakeRouting; select: Select }) {
  const { decision } = routing
  return (
    <section
      aria-label="Routing decision"
      className="space-y-1.5 text-xs leading-4 text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge
          tone={decision === 'hold' ? 'warning' : decision === 'continue' ? 'info' : 'neutral'}
        >
          <GitBranch aria-hidden className="size-3.5" />
          {decisions[decision]}
        </Badge>
        {decision !== 'unknown' && (
          <span className="inline-flex items-center gap-1">
            <Folder aria-hidden className="size-3.5 shrink-0" />
            {routing.project ? projectNames[routing.project] : 'No project recorded'}
            {routing.project && routing.projectSource && ' from ' + scope[routing.projectSource]}
          </span>
        )}
      </div>
      {decision === 'unknown' ? (
        <p>No routing decision was saved for this message.</p>
      ) : (
        <>
          <p>
            {reasons[routing.reason]}
            {routing.workUnavailable && ' The original work is unavailable.'}
          </p>
          {routing.context.length > 0 ? (
            <div className="space-y-1">
              <h3 className="font-medium text-foreground">Context used</h3>
              <ol className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                {routing.context.map((source, index) => (
                  <li className="max-w-full" key={index}>
                    <ContextLink source={source} select={select} />
                  </li>
                ))}
              </ol>
            </div>
          ) : decision === 'continue' ? (
            <p>No earlier messages were recorded as context.</p>
          ) : null}
        </>
      )}
    </section>
  )
}
