import { useEffect, useReducer, useState } from 'react'
import { Check, Clock3, LockKeyhole, RotateCw, X } from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import type { Operation, OperationResult, Overview } from '../../server/operations.ts'
import { Button } from './ui/button.tsx'
import { Panel } from './ui/controls.tsx'
import './reviews.css'

type Props = {
  data: Overview
  perform: (input: Operation) => Promise<OperationResult>
  pending: boolean
}
type Review = Overview['approvals'][number]
type Decision = Extract<Operation, { action: 'decide' }>

const statuses = {
  submitted: 'Submitted',
  pending: 'Pending',
  rejected: 'Rejected',
  denied: 'Denied',
  executing: 'Executing',
  expired: 'Expired',
  failed: 'Failed',
}

function valid(value: string) {
  return /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))
}

function Timestamp({ at }: { at: number }) {
  const date = new Date(at)
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      })}
    </time>
  )
}

function RetryForm({ repo, data, pending, perform }: Props & { repo: string }) {
  const [run, setRun] = useState(data.sample ? '1842' : '')
  const [attempt, setAttempt] = useState(data.sample ? '1' : '')
  const [decision, setDecision] = useState<Decision>()
  const [, refresh] = useReducer((value) => value + 1, 0)
  const now = Date.now()
  const requests = data.approvals.map((item) =>
    item.status === 'pending' && item.expiresAt <= now
      ? { ...item, status: 'expired' as const, updatedAt: item.expiresAt }
      : item,
  )
  const waiting = requests.filter((item) => item.status === 'pending')
  const history = requests.filter((item) => item.status !== 'pending')
  const selected = waiting.find((item) => item.id === decision?.id)
  const expires = Math.min(...waiting.map((item) => item.expiresAt))
  // A tab left open should lose its confirm button at the deadline, even
  // without a refresh. The server checks expiry again when claiming the row.
  useEffect(() => {
    if (!Number.isFinite(expires)) return
    const timer = setTimeout(refresh, Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])
  const existing = requests.find(
    (item) => item.runId === Number(run) && item.attempt === Number(attempt) && item.repo === repo,
  )
  const ready = valid(run) && valid(attempt) && !pending && !existing
  const approving = decision?.decision === 'approve'
  function submit(input: Operation) {
    setDecision(undefined)
    // The workspace reports request errors and refreshes the authoritative list.
    void perform(input).catch(() => {})
  }
  return (
    <div className="reviews">
      <section>
        <h2 className="flex items-center gap-2">
          <img src={github} className="size-4" alt="" />
          Retry failed jobs
        </h2>
        <form
          className="review-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (ready)
              submit({ action: 'propose', repo, runId: Number(run), attempt: Number(attempt) })
          }}
        >
          <label>
            Repository
            <span className="relative block">
              <input value={repo} readOnly title={repo} />
              <LockKeyhole
                size={13}
                className="absolute top-1/2 right-3 -translate-y-1/2 text-muted"
              />
            </span>
          </label>
          <label>
            Run ID
            <input
              inputMode="numeric"
              required
              value={run}
              placeholder="Run ID"
              disabled={pending}
              onChange={(e) => setRun(e.target.value)}
              aria-invalid={!!run && !valid(run)}
            />
          </label>
          <label>
            Attempt
            <input
              inputMode="numeric"
              required
              value={attempt}
              placeholder="Attempt"
              disabled={pending}
              onChange={(e) => setAttempt(e.target.value)}
              aria-invalid={!!attempt && !valid(attempt)}
            />
          </label>
          <Button type="submit" disabled={!ready}>
            <RotateCw size={14} />
            Propose retry
          </Button>
          <p role="status">
            {(run && !valid(run)) || (attempt && !valid(attempt))
              ? 'Enter positive whole numbers for both fields.'
              : existing
                ? existing.status === 'pending'
                  ? 'Review the saved request below. You have 10 minutes from submission to decide.'
                  : 'This attempt already has a request. Each attempt can be proposed once.'
                : data.sample
                  ? 'Sample mode. All retries are simulated locally.'
                  : 'Proposals expire after 10 minutes. A separate approval is required to retry jobs.'}
          </p>
        </form>
      </section>

      {!!waiting.length && (
        <section>
          <h2>Pending review</h2>
          <ul aria-label="Pending review" className="messages-panel">
            {waiting.map((item) => (
              <li key={item.id}>
                <Target item={item} />
                <span className="review-time">
                  <Clock3 size={13} />
                  Expires <Timestamp at={item.expiresAt} />
                </span>
                <div className="review-buttons">
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      setDecision({ action: 'decide', id: item.id, decision: 'reject' })
                    }
                  >
                    <X size={14} />
                    Reject
                  </Button>
                  <Button
                    size="small"
                    variant="solid"
                    disabled={pending}
                    onClick={() =>
                      setDecision({ action: 'decide', id: item.id, decision: 'approve' })
                    }
                  >
                    <Check size={14} />
                    Approve
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>History</h2>
        {history.length ? (
          <ul aria-label="Retry history" className="messages-panel">
            {history.map((item) => (
              <li key={item.id}>
                <Target item={item} />
                <span className="review-time">
                  <Timestamp at={item.updatedAt} />
                </span>
                <span className="review-state" data-state={item.status}>
                  {statuses[item.status]}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No past requests.</p>
        )}
        {history.some((item) => ['submitted', 'executing', 'failed'].includes(item.status)) && (
          <p className="mt-2 text-xs text-muted">
            {data.sample
              ? 'Sample history is local. No GitHub jobs were run.'
              : 'History shows retry requests. Check GitHub Actions for the actual workflow result.'}
          </p>
        )}
      </section>

      {selected && decision && (
        <Panel
          title={approving ? 'Approve retry?' : 'Reject request?'}
          onClose={() => setDecision(undefined)}
        >
          <p className="mt-3 mb-4 text-sm text-muted">
            {approving
              ? data.sample
                ? 'This simulates a retry locally. No GitHub jobs will run.'
                : 'Piteser will verify this attempt, then ask GitHub to rerun its failed jobs once.'
              : 'This closes the request permanently. You cannot propose this attempt again.'}
          </p>
          <dl>
            <div>
              <dt>Repository</dt>
              <dd>{selected.repo}</dd>
            </div>
            <div>
              <dt>Run ID</dt>
              <dd>{selected.runId}</dd>
            </div>
            <div>
              <dt>Attempt</dt>
              <dd>{selected.attempt}</dd>
            </div>
            <div>
              <dt>Expires</dt>
              <dd>
                <Timestamp at={selected.expiresAt} />
              </dd>
            </div>
          </dl>
          <div className="review-buttons mt-4">
            <Button variant="ghost" onClick={() => setDecision(undefined)}>
              Cancel
            </Button>
            <Button
              variant="solid"
              disabled={pending}
              onClick={() => {
                if (!pending && selected.expiresAt > Date.now()) submit(decision)
              }}
            >
              {approving ? 'Confirm retry' : 'Confirm rejection'}
            </Button>
          </div>
        </Panel>
      )}
    </div>
  )
}

function Target({ item }: { item: Review }) {
  return (
    <div className="min-w-0">
      <span className="block font-medium">
        Run #{item.runId} · Attempt {item.attempt}
      </span>
      <span className="block text-xs text-muted">{item.repo}</span>
    </div>
  )
}

export function Reviews(props: Props) {
  const retry = props.data.definitions.find(
    (tool) =>
      tool.name === 'github_retry_failed' &&
      tool.effect === 'write' &&
      tool.resource.connection.integration === 'github',
  )
  if (!retry)
    return (
      <p className="text-[13px] text-muted">
        GitHub retries are disabled. Enable <code>github.retry</code> in the private tool
        configuration to review failed jobs.
      </p>
    )
  const repo = retry.resource.id
  return <RetryForm key={repo + String(props.data.sample)} repo={repo} {...props} />
}
