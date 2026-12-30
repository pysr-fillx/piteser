import type { IntakeDetail } from '@piteser/core/operations/intake'
import { AgentLink, Delivery, DeliveryReviewLink, WorkBadge } from '@piteser/dashboard'
import { ChevronRight, ListChecks, MessageSquareReply, UsersRound } from 'lucide-react'

export function Assignment({ assignment }: Pick<IntakeDetail, 'assignment'>) {
  if (!assignment) return null
  const { agents, status, delivery } = assignment
  return (
    <section aria-label="Related work" className="@container">
      <div className="flex flex-col gap-2 rounded-lg border bg-secondary/30 px-2.5 py-2 text-xs @md:flex-row @md:items-center">
        <div className="flex flex-wrap items-center gap-1.5 @md:grid">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <ListChecks className="size-3.5 text-primary" aria-hidden />
            Work status
          </span>
          <div>
            <WorkBadge status={status} />
          </div>
        </div>
        <ChevronRight
          aria-hidden
          className="hidden size-3.5 shrink-0 text-muted-foreground @md:block"
        />
        <div className="min-w-0 flex-1">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <UsersRound className="size-3.5 text-primary" aria-hidden />
            Assigned agents
          </span>
          {agents.length ? (
            <div className="mt-0.5 flex flex-wrap gap-x-2.5 gap-y-1">
              {agents.map((agent) => (
                <AgentLink key={agent.id + agent.role} agent={agent} />
              ))}
            </div>
          ) : (
            <p className="mt-0.5 text-muted-foreground">Unassigned</p>
          )}
        </div>
        {delivery && (
          <>
            <ChevronRight
              aria-hidden
              className="hidden size-3.5 shrink-0 text-muted-foreground @md:block"
            />
            <div className="grid min-w-0 gap-1 @md:max-w-[36%]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <MessageSquareReply className="size-3.5 text-primary" aria-hidden />
                {delivery.destination === 'slack-thread' ? 'Work replies' : 'Direct reply'}
              </span>
              <Delivery summary={delivery} compact />
              <DeliveryReviewLink summary={delivery} />
            </div>
          </>
        )}
      </div>
    </section>
  )
}
