import { useState } from 'react'
import { FolderGit2, GitBranch, GitPullRequest, Play, Square } from 'lucide-react'
import type { DiscussionMessage } from '@piteser/core/discussion'
import {
  automaticDecisionModel,
  workAgentId,
  workAgents,
  type WorkAgentId,
} from '@piteser/core/participation'
import {
  activeRun,
  maxRunAttempts,
  pullUrl,
  runReasoningEffort,
  runTaskLimit,
  type WorkRun,
} from '@piteser/core/runs'
import { closed } from '@piteser/core/work'
import type { WorkDetail } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { AgentIcon, joinedForVersion } from './agents.tsx'
import { useSaveRun } from './data.ts'
import { stamp } from './parts.tsx'

export function availableAgents({ item, agents, runs }: WorkDetail) {
  if (!runs.enabled || runs.automatic || closed(item.state.status)) return []
  return agents.filter(
    (agent) =>
      joinedForVersion(agent, item.version) &&
      !runs.items.some((run) => run.agentId === agent.id && activeRun(run)),
  )
}

export function RunForm({
  data,
  version,
  from,
  onClose,
  onSaved,
}: {
  data: WorkDetail
  version: number
  from: DiscussionMessage | undefined
  onClose: () => void
  onSaved: () => void
}) {
  const { item } = data
  const [agents] = useState(() => availableAgents(data))
  const [expectedBase] = useState(data.runs.baseCommit)
  const [expectedModel] = useState(data.runs.model)
  const [agentId, setAgentId] = useState<WorkAgentId | ''>(() => {
    const preferred = from?.agentId ?? from?.mentions[0]
    return agents.find((a) => a.id === preferred)?.id ?? (agents.length === 1 ? agents[0]!.id : '')
  })
  const [task, setTask] = useState(from?.text ?? '')
  const save = useSaveRun()
  const agent = agents.find((a) => a.id === agentId)
  const decisionId = agent?.history[0]?.id
  const stale =
    item.version !== version ||
    !expectedBase ||
    data.runs.baseCommit !== expectedBase ||
    !expectedModel ||
    data.runs.model !== expectedModel ||
    (agent &&
      !availableAgents(data).some((a) => a.id === agent.id && a.history[0]?.id === decisionId))
  return (
    <Panel title="Review run" onClose={onClose}>
      <div className="work-form">
        <strong>
          W-{item.id} · {item.definition.title} · v{version}
        </strong>
        <p>
          Base commit <code className="break-all">{expectedBase}</code>
        </p>
        <label>
          Joined agent
          <select
            value={agent?.id ?? ''}
            onChange={(event) => setAgentId(workAgentId.parse(event.target.value))}
            disabled={stale || save.isPending}
          >
            <option value="" disabled>
              Choose an agent
            </option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="work-byline">
          {agent && <div>Decision model · {agent.model}</div>}
          <div>
            Run model · {expectedModel} · {runReasoningEffort} reasoning
          </div>
        </div>
        <label>
          Run task
          <textarea
            rows={5}
            value={task}
            onChange={(event) => setTask(event.target.value)}
            maxLength={runTaskLimit}
            disabled={save.isPending}
            placeholder="What should this agent do and verify?"
          />
        </label>
        {from && (
          <p>
            Drafted from {from.agentId ? workAgents[from.agentId].name : 'your message'} · v
            {from.workVersion}. Review the instructions before approving.
          </p>
        )}
        <p>
          The host runner will receive this task and work in a separate Git worktree. Changes stay
          local for your review. Nothing is pushed or merged automatically.
        </p>
        {stale && (
          <p role="alert">The work, agent, model or base commit changed. Close and review again.</p>
        )}
        {save.error && <p role="alert">{save.error.message}</p>}
        <div className="work-actions">
          <Button disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="solid"
            disabled={stale || !decisionId || !task.trim() || save.isPending}
            onClick={() => {
              if (agent && decisionId && expectedBase && expectedModel && !stale)
                save.mutate(
                  {
                    action: 'start',
                    id: item.id,
                    version,
                    agentId: agent.id,
                    decisionId,
                    expectedBase,
                    expectedModel,
                    task: task.trim(),
                  },
                  { onSuccess: onSaved },
                )
            }}
          >
            <Play size={14} />
            {save.isPending ? 'Starting…' : 'Approve and start'}
          </Button>
        </div>
      </div>
    </Panel>
  )
}

function RunDetails({ run }: { run: WorkRun }) {
  return (
    <article className="work-entry">
      <AgentIcon id={run.agentId} />
      <div>
        <div className="agent-name">
          {workAgents[run.agentId].name}
          <span className="agent-state" data-state={run.status}>
            {run.status}
          </span>
        </div>
        <div className="work-byline">
          Run #{run.id} · v{run.workVersion} · {run.model && run.model + ' · '}
          <time>{stamp(run.createdAt)}</time>
        </div>
        <p className="work-entry-text">{run.task}</p>
        {run.checks && (
          <div className="work-byline">
            {activeRun(run)
              ? run.pullRequest
                ? 'Verified · Opening draft PR'
                : 'Automatic · Attempt ' + (run.checks.length + 1) + ' of ' + maxRunAttempts
              : run.status === 'succeeded'
                ? 'Automatic · All criteria verified'
                : 'Automatic run'}
          </div>
        )}
        {run.pullRequest?.number && (
          <a
            className="work-pull-request"
            href={pullUrl(run.pullRequest)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <GitPullRequest size={14} />
            {run.pullRequest.repository} #{run.pullRequest.number}
          </a>
        )}
        {run.summary && <p className="work-result">{run.summary}</p>}
        {(run.startedAt !== null ||
          run.finishedAt !== null ||
          run.worktree ||
          run.baseCommit ||
          run.files.length > 0) && (
          <details className="work-run-details">
            <summary>
              {run.worktree ?? 'Run details'}
              {run.files.length > 0 &&
                ' · ' + run.files.length + (run.files.length === 1 ? ' file' : ' files')}
            </summary>
            {run.baseCommit && (
              <div>
                Base commit <code>{run.baseCommit}</code>
              </div>
            )}
            {run.pullRequest && (
              <>
                <div>
                  Branch <code>{run.pullRequest.branch}</code> →{' '}
                  <code>{run.pullRequest.baseBranch}</code>
                </div>
                <div>
                  Verified commit <code>{run.pullRequest.commit}</code>
                </div>
              </>
            )}
            {run.startedAt !== null && <div>Started {stamp(run.startedAt)}</div>}
            {run.finishedAt !== null && <div>Finished {stamp(run.finishedAt)}</div>}
            {run.checks?.map((check, i) =>
              check.status === 'passed' ? (
                <div key={i}>
                  <strong>Attempt {i + 1} · Passed</strong>
                  {check.evidence.map((proof, index) => (
                    <div key={index}>
                      {index + 1}. {proof}
                    </div>
                  ))}
                </div>
              ) : (
                <div key={i}>
                  Attempt {i + 1} · {check.status === 'blocked' ? 'Blocked' : 'Needs changes'} ·{' '}
                  {check.feedback}
                </div>
              ),
            )}
            {run.files.length > 0 && (
              <ul aria-label="Changed files">
                {run.files.map((file) => (
                  <li key={file}>
                    <code>{file}</code>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </div>
    </article>
  )
}

function automaticStatus({ item, runs, agents, discussion }: WorkDetail) {
  if (closed(item.state.status)) return 'This work is closed.'
  if (item.state.status === 'waiting') return 'Automation is paused while this work is waiting.'
  const current = runs.items.find((run) => run.workVersion === item.version && run.checks)
  if (current?.status === 'cancelled')
    return 'Automation stopped for this revision. A new revision can start another run.'
  if (current && activeRun(current))
    return runs.destination
      ? 'The agent will open a draft PR after verification. Merging stays separate.'
      : 'Work completes when the project verifier confirms every criterion.'
  if (agents.some((agent) => agent.history[0]?.action === 'pending'))
    return 'Luna is deciding which agents should join.'
  if (discussion.pending)
    return 'The run will start when the team finishes discussing this revision.'
  if (
    !agents.some(
      (agent) => agent.model === automaticDecisionModel && joinedForVersion(agent, item.version),
    )
  )
    return 'Waiting for a Luna agent to join this revision.'
  return 'A joined agent will start automatically in a separate Git worktree.'
}

export function WorkRuns({ data, onCreate }: { data: WorkDetail; onCreate: () => void }) {
  const { runs, item } = data
  const eligible = availableAgents(data)
  const [selected, setSelected] = useState<number>()
  const target = runs.items.find((run) => run.id === selected)
  const save = useSaveRun()
  const close = () => setSelected(undefined)
  return (
    <section aria-label="Agent runs">
      <div className="work-progress agent-summary">
        <FolderGit2 size={16} />
        <strong>{runs.automatic ? 'Automatic runs' : 'Isolated worktrees'}</strong>
        {runs.destination && (
          <span>
            Draft PR · {runs.destination.repository} → {runs.destination.baseBranch}
          </span>
        )}
        {runs.model && (
          <span>
            {runs.model}
            {runs.automatic && ' · ' + runReasoningEffort}
          </span>
        )}
        {!!eligible.length && (
          <Button size="small" onClick={onCreate}>
            <Play size={14} />
            New run
          </Button>
        )}
      </div>
      <p className="work-byline">
        {runs.automatic
          ? automaticStatus(data)
          : closed(item.state.status)
            ? 'This work is closed.'
            : !runs.enabled
              ? 'Runs are off for this revision. A host runner and repository are required.'
              : !eligible.length
                ? runs.items.some(activeRun)
                  ? 'Each joined agent can run one task at a time on this work.'
                  : 'An agent needs to join this revision before you can approve a task.'
                : 'Approve one task per run. Each agent gets a separate Git worktree for your review.'}
      </p>
      {!runs.items.length && (
        <div className="work-empty">
          <GitBranch size={19} />
          No runs yet
        </div>
      )}
      {runs.items.map((run) => (
        <div className="work-run" key={run.id}>
          <RunDetails run={run} />
          {runs.enabled && activeRun(run) && (
            <Button
              size="small"
              onClick={() => {
                save.reset()
                setSelected(run.id)
              }}
            >
              <Square size={12} />
              Cancel run #{run.id}
            </Button>
          )}
        </div>
      ))}
      {target && (
        <Panel title={'Cancel run #' + target.id + '?'} onClose={close}>
          <div className="work-form">
            <strong>{workAgents[target.agentId].name}</strong>
            <p className="whitespace-pre-wrap">{target.task}</p>
            {target.checks && <p>Cancellation stops automatic retries for this revision.</p>}
            {!activeRun(target) && <p role="status">This run has already ended.</p>}
            {save.error && <p role="alert">{save.error.message}</p>}
            <div className="work-actions">
              <Button onClick={close}>Close</Button>
              <Button
                variant="solid"
                disabled={save.isPending || !activeRun(target) || !runs.enabled}
                onClick={() =>
                  save.mutate(
                    { action: 'cancel', id: item.id, version: item.version, runId: target.id },
                    { onSuccess: close },
                  )
                }
              >
                Cancel run
              </Button>
            </div>
          </div>
        </Panel>
      )}
    </section>
  )
}
