import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  GitBranch,
  Code2,
  Smartphone,
  ArrowLeftRight,
  Link2,
  Pause,
  PenTool,
  ScanSearch,
} from 'lucide-react'
import { closed } from '@piteser/core/work'
import { modelChanged } from '@piteser/core/participation'
import type { WorkDetail } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { useSaveParticipation } from './data.ts'
import { stamp } from './parts.tsx'

type Agent = WorkDetail['agents'][number]
const icons = {
  design: PenTool,
  qa: ScanSearch,
  investigator: GitBranch,
  engineer: Code2,
  mobile: Smartphone,
  exchange: ArrowLeftRight,
}
export const actions = {
  join: 'Joined',
  watch: 'Watching',
  pass: 'Passed',
  pending: 'Deciding',
  failed: 'Review failed',
  superseded: 'Superseded',
  paused: 'Paused',
  ended: 'Ended',
}
export function AgentIcon({ id, size = 17 }: { id: Agent['id']; size?: number }) {
  const Icon = icons[id]
  return (
    <span className={'agent-icon ' + id}>
      <Icon size={size} />
    </span>
  )
}
export function joinedForVersion(agent: Agent, version: number) {
  const latest = agent.history[0]
  return (
    agent.participation?.status === 'joined' &&
    latest?.action === 'join' &&
    latest.model === agent.model &&
    latest.workVersion === version
  )
}
export function agentStatus(agent: Agent) {
  const {
    participation,
    history: [latest],
  } = agent
  if (participation?.status === 'joined') return actions.join
  if (participation?.status === 'watching') return actions.watch
  return latest ? actions[latest.action] : 'No decision'
}

export function WorkAgents({ data, onEvidence }: { data: WorkDetail; onEvidence: () => void }) {
  const { agents, item } = data
  const [selected, setSelected] = useState<Agent['id']>()
  const current = agents.find((a) => a.id === selected)
  const ended = closed(item.state.status)
  const count = (label: string) => agents.filter((agent) => agentStatus(agent) === label).length
  return (
    <section aria-label="Agent participation">
      <div className="work-progress agent-summary">
        {ended ? (
          <strong>Participation ended</strong>
        ) : (
          <>
            <strong>{count('Joined')} joined</strong>
            <span>{count('Watching')} watching</span>
            <span>{count('Passed')} passed</span>
            {count('Paused') > 0 && <span>{count('Paused')} paused</span>}
            <Button size="small" variant="ghost" onClick={onEvidence}>
              <Link2 size={14} />
              Link evidence
            </Button>
          </>
        )}
      </div>
      {agents.map((agent) => {
        const latest = agent.history[0]
        const label = agentStatus(agent)
        return (
          <button
            key={agent.id}
            className="work-agent"
            aria-haspopup="dialog"
            aria-label={agent.name + ', ' + label}
            onClick={() => setSelected(agent.id)}
          >
            <AgentIcon id={agent.id} />
            <span>
              <span className="agent-name">
                {agent.name}
                <span className="agent-state" data-state={label}>
                  {label}
                </span>
              </span>
              <span className="agent-reason">
                {!agent.local && modelChanged(agent.model, latest?.model) && (
                  <strong>{latest?.model} · </strong>
                )}
                {latest?.reason ??
                  (ended
                    ? 'No decision recorded.'
                    : 'Review this work or wait for its next update.')}
              </span>
            </span>
            <ChevronRight size={15} />
          </button>
        )
      })}
      {current && <AgentPanel agent={current} item={item} onClose={() => setSelected(undefined)} />}
    </section>
  )
}

// Keep identical decisions compact while preserving each revision and its trigger.
function recentDecisions(history: Agent['history']) {
  const groups: { entry: Agent['history'][number]; earlier: Agent['history'] }[] = []
  for (const entry of history) {
    const last = groups.at(-1)
    if (
      last &&
      last.entry.action === entry.action &&
      last.entry.reason === entry.reason &&
      last.entry.model === entry.model
    )
      last.earlier.push(entry)
    else groups.push({ entry, earlier: [] })
  }
  return groups
}

function AgentPanel({
  agent,
  item,
  onClose,
}: {
  agent: Agent
  item: WorkDetail['item']
  onClose: () => void
}) {
  const { history, participation } = agent
  const latest = history[0]
  const changed = !agent.local && modelChanged(agent.model, latest?.model)
  const paused = participation?.status === 'paused'
  const outdated = latest && latest.workVersion !== item.version
  const canReview =
    !paused &&
    (!latest || outdated || changed || latest.action === 'failed' || latest.action === 'superseded')
  const save = useSaveParticipation(onClose)
  const change = (action: 'review' | 'pause' | 'resume') =>
    save.mutate({
      id: item.id,
      version: item.version,
      agentId: agent.id,
      action,
      latest: latest?.id ?? null,
    })
  return (
    <Panel title={agent.name} onClose={onClose}>
      <div className="agent-panel">
        <p>{agent.instructions}</p>
        {agent.focus && (
          <p>
            <strong>{agent.project}</strong> · {agent.focus}
          </p>
        )}
        <dl>
          <div>
            <dt>Decision model</dt>
            <dd>
              {agent.model} · {agent.local ? 'Local rules' : 'Chat model'}
            </dd>
          </div>
          <div>
            <dt>Participation</dt>
            <dd>
              {agentStatus(agent)}
              {participation && ' since ' + stamp(participation.since)}
            </dd>
          </div>
        </dl>
        <Link to="/operations" search={{ tab: 'agents', agent: agent.id }} className="op-hint">
          View in Agents
          <ArrowUpRight size={14} />
        </Link>
        <p>Joining signals that the agent can help. Tool access and runs stay separate.</p>
        {!closed(item.state.status) && (
          <div className="agent-controls">
            <Button
              size="small"
              disabled={save.isPending}
              onClick={() => change(paused ? 'resume' : 'pause')}
            >
              {paused ? <ArrowRight size={14} /> : <Pause size={14} />}
              {paused ? 'Resume participation' : 'Pause participation'}
            </Button>
            {canReview && (
              <Button
                size="small"
                variant="solid"
                disabled={save.isPending}
                onClick={() => change('review')}
              >
                {changed
                  ? 'Review with new model'
                  : outdated
                    ? 'Review current revision'
                    : latest
                      ? 'Retry decision'
                      : 'Request decision'}
              </Button>
            )}
          </div>
        )}
        {save.error && <p role="alert">{save.error.message}</p>}
        <h3>Recent decisions · W-{item.id}</h3>
        {!history.length && <p>No decisions recorded yet.</p>}
        <ol>
          {recentDecisions(history).map(({ entry, earlier }) => (
            <li key={entry.id}>
              <div className="agent-name">
                <strong>{actions[entry.action]}</strong>
                <span>v{entry.workVersion}</span>
                <time>{stamp(entry.at)}</time>
              </div>
              <p>{entry.reason}</p>
              <small>
                {entry.trigger}
                {entry.model && ' · ' + entry.model}
              </small>
              {earlier.length > 0 && (
                <details>
                  <summary>
                    Same decision on {earlier.length} earlier{' '}
                    {earlier.length === 1 ? 'review' : 'reviews'}
                  </summary>
                  {earlier.map((review) => (
                    <p key={review.id}>
                      v{review.workVersion} · {review.trigger} · {stamp(review.at)}
                    </p>
                  ))}
                </details>
              )}
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  )
}
