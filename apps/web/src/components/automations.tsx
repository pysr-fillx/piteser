import { ChevronRight, LockKeyhole } from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import aws from '@lobehub/icons-static-svg/icons/aws-brand-color.svg'
import type { AutomationRecord } from '../../../bot/src/automation/queue.ts'
import './automations.css'

type Source = AutomationRecord['source']
type Props = {
  events: readonly AutomationRecord[]
  rules: readonly { source: Source; target: string; enabled: boolean }[]
}

const triggers = {
  github: { name: 'GitHub', icon: github, label: 'Workflow failed' },
  aws: { name: 'AWS', icon: aws, label: 'CloudWatch alarm' },
}
const statusText = {
  received: 'This event was recorded without starting an investigation.',
  queued: 'Run npm run automate -- drain on the host to process queued events.',
  running:
    'The investigation started. If it was interrupted, check its audit records before proceeding.',
  failed: 'The investigation failed. Check the model configuration, tool access and audit log.',
  completed: 'No report is available.',
}
const receivedAt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function Mark({ source }: { source: Source }) {
  return (
    <img
      className="size-4 shrink-0 object-contain"
      src={triggers[source].icon}
      data-source={source}
      alt=""
    />
  )
}

function Delivery({ event }: { event: AutomationRecord }) {
  const { source, eventId, identity, status, at } = event
  const [run, attempt] = eventId.split(':')
  const target =
    source === 'github'
      ? identity + ' · Attempt ' + attempt
      : identity.split(':').slice(2).join(':')
  const date = new Date(at)
  return (
    <details className="automation-event">
      <summary>
        <Mark source={source} />
        <span className="min-w-0">
          <span className="block font-medium">
            {source === 'github' ? 'Workflow run #' + run + ' failed' : triggers.aws.label}
          </span>
          <span className="block truncate text-xs text-muted">{target || identity}</span>
        </span>
        <time dateTime={date.toISOString()} title={date.toLocaleString()}>
          {receivedAt.format(date)}
        </time>
        <span className="automation-state" data-state={status}>
          {status}
        </span>
        <ChevronRight className="automation-chevron" size={15} />
      </summary>
      <div className="automation-detail">
        {event.report ? (
          <>
            <h3>
              <LockKeyhole size={13} />
              Private report
            </h3>
            <p className="whitespace-pre-wrap">{event.report}</p>
          </>
        ) : (
          <p className="text-muted">{statusText[status]}</p>
        )}
        <div className="automation-meta">
          <div>
            {triggers[source].name} · {identity}
          </div>
          <div>
            Event ID <code>{eventId}</code>
          </div>
          {event.serviceId && event.agentId && (
            <div>
              Run as {event.serviceId} · Agent {event.agentId}
            </div>
          )}
          {event.runId && (
            <div>
              Audit run <code>{event.runId}</code>
            </div>
          )}
        </div>
      </div>
    </details>
  )
}

export function Automations({ events, rules }: Props) {
  return (
    <div className="automations">
      <section>
        <h2>Trigger rules</h2>
        {rules.length ? (
          <div className="messages-panel">
            <table aria-label="Trigger rules">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Trigger</th>
                  <th>Target</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {rules.map(({ source, target, enabled }) => (
                  <tr key={source}>
                    <th scope="row">
                      <span className="flex items-center gap-2">
                        <Mark source={source} />
                        {triggers[source].name}
                      </span>
                    </th>
                    <td>{triggers[source].label}</td>
                    <td className="automation-target">{target}</td>
                    <td>
                      <span
                        className="automation-state"
                        data-state={enabled ? 'enabled' : 'received'}
                      >
                        {enabled ? 'Investigate' : 'Record only'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted">
            Configure a GitHub repository or CloudWatch alarm in <code>tools.json</code> to receive
            events.
          </p>
        )}
      </section>
      <section>
        <h2>Recent events</h2>
        {events.length ? (
          <div className="messages-panel">
            {events.map((event) => (
              <Delivery key={event.seq} event={event} />
            ))}
          </div>
        ) : (
          <p className="text-muted">No workflow failures or alarms recorded yet.</p>
        )}
      </section>
    </div>
  )
}
