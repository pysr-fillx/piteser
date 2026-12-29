import { ArrowUpRight, ChevronDown, ClipboardCheck } from 'lucide-react'
import type { BoardComment, Discussion, ProjectCheck } from '@piteser/core'

const slackStatuses = {
  verified: 'Verified',
  not_found: 'No match',
  ambiguous: 'Multiple matches',
  no_access: 'No channel access',
  incomplete: 'Incomplete check',
  unavailable: 'Check unavailable',
}

const liveStatuses = {
  ok: 'Checked',
  no_match: 'No match',
  unsupported: 'Outside lookup scope',
  unavailable: 'Check unavailable',
  inconsistent: 'Records disagree',
}

const cupStages = {
  identity: 'Could not verify the AWS identity.',
  target: 'Could not confirm the configured host is running.',
  session: 'The read-only session could not complete.',
  receipt: 'Could not validate the result.',
}

function ProjectProof({ check }: { check: ProjectCheck }) {
  const { cloud, snapshots, observations, unavailable, github, cup } = check
  return (
    <div className="space-y-1 text-muted-foreground">
      {snapshots.map((snapshot, i) => (
        <div key={i}>
          <span className="font-medium text-foreground">
            {snapshot.reviewed ? 'Reviewed snapshot' : 'Local snapshot'} · {snapshot.repo}{' '}
            <code title={snapshot.sha}>{snapshot.sha.slice(0, 10)}</code>
          </span>
          <div>
            {snapshot.matches} {snapshot.matches === 1 ? 'location' : 'locations'} returned
            {snapshot.sample &&
              ' · ' +
                snapshot.sample.inspected +
                ' of ' +
                snapshot.sample.candidates +
                ' candidate files inspected'}
          </div>
        </div>
      ))}
      {unavailable > 0 && (
        <div className="text-[var(--warning)]">
          {check.checked} checks finished · {unavailable} unavailable or incomplete
        </div>
      )}
      {!snapshots.length && !unavailable && !github && <div>Repository checks skipped</div>}
      {github && (
        <div>
          CashMine on GitHub ·{' '}
          {github.status === 'ok' && (github.policyUnavailable || github.searchUnavailable)
            ? 'Partial check'
            : liveStatuses[github.status]}{' '}
          · <time dateTime={github.checkedAt}>{new Date(github.checkedAt).toLocaleString()}</time>
          {github.status === 'ok' && github.example && (
            <div>
              Policy example · {github.example.commissionSharePercent}% of eligible commission ·{' '}
              {github.example.totalSavingsPercent}% total member savings against standard fees
            </div>
          )}
          {github.searchUnavailable && (
            <div className="text-[var(--warning)]">Issue and pull request lookup unavailable.</div>
          )}
          {github.policyUnavailable && (
            <div className="text-[var(--warning)]">Coinbase settlement policy unavailable.</div>
          )}
          {github.status === 'ok' && github.numbers.length > 0 && (
            <div className="flex flex-wrap gap-x-3">
              {github.numbers.map((number) => (
                <a
                  key={number}
                  className="inline-flex min-h-10 items-center gap-1 text-[var(--brand)] underline"
                  href={`https://github.com/Cashmine-ai/cashmine/issues/${number}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  #{number} <ArrowUpRight className="size-3" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {cup && (
        <div className={cup.status === 'ok' ? undefined : 'text-[var(--warning)]'}>
          Coinbase Cup on AWS · Nov 2026 · {liveStatuses[cup.status]} ·{' '}
          <time dateTime={cup.checkedAt}>{new Date(cup.checkedAt).toLocaleString()}</time>
          {cup.status === 'unavailable' && cup.stage && <div>{cupStages[cup.stage]}</div>}
          {cup.status === 'ok' && cup.verified && (
            <>
              <div>
                Approved share · {cup.verified.commissionSharePercent}% of eligible commission
                received by CashMine ·{' '}
                {cup.verified.laterProposal ? 'Later proposal found' : 'No later proposal'}
              </div>
              <div>
                {cup.verified.settlements
                  ? `${cup.verified.matching} of ${cup.verified.settlements} settlements matched`
                  : 'No settlements found'}{' '}
                · {cup.verified.pendingCupWork ? 'Pending Cup work' : 'No pending Cup work'}
              </div>
              <div>
                {cup.verified.creditRecorded ? 'Credit recorded' : 'No credit recorded'} ·{' '}
                {cup.verified.deliveredCupClaim
                  ? 'At least one delivered claim'
                  : 'No delivered claim recorded'}
              </div>
            </>
          )}
        </div>
      )}
      {observations > 0 && (
        <div>
          {observations} saved operator {observations === 1 ? 'observation' : 'observations'} ·
          historical
        </div>
      )}
      {typeof cloud === 'string' ? (
        <div>CloudWatch {cloud}</div>
      ) : (
        <div>
          CloudWatch · {cloud.region} · {cloud.metricAlarms.OK} OK · {cloud.metricAlarms.ALARM} in
          alarm · {cloud.metricAlarms.INSUFFICIENT_DATA} with insufficient data
        </div>
      )}
    </div>
  )
}

type Result = NonNullable<BoardComment['patchCheck']>['baseline']
export function checkLabel(result: Result) {
  if (result.status === 'unavailable') return 'Unavailable'
  if (result.passed == null || result.failed == null)
    return result.status === 'passed' ? 'Passed' : 'Failed'
  return result.passed + ' passed · ' + result.failed + ' failed'
}

// Only structured host records from this exact delegation are evidence.
// A later invitation or a convincing string in an answer must not change it.
export function WhatWasChecked({ post, summary }: { post: Discussion; summary: BoardComment }) {
  if (!summary.runId || summary.boardRole !== 'coordinator') return null
  const reports = post.comments.filter(
    (entry) => entry.runId === summary.runId && entry.boardRole === 'specialist',
  )
  const slack = summary.slackVerification
  const recorded = reports.some((entry) => !!entry.projectRead)
  const patch = reports.find((entry) => entry.patchSource || entry.patchCheck)
  const source = patch?.patchSource ?? patch?.patchCheck
  const draft = patch?.patchCheck
  return (
    <details className="group/proof my-1 rounded-xl border bg-[var(--surface-subtle)] px-3 text-xs leading-relaxed wrap-anywhere">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-medium">
        <ClipboardCheck className="size-4 text-[var(--brand)]" />
        What was checked
        <ChevronDown className="ml-auto size-4 group-open/proof:rotate-180" />
      </summary>
      <div className="divide-y border-t pb-2">
        {[...reports, summary].map((report) => (
          <div key={report.id} className="py-2">
            <div className="font-medium">
              {report.author?.name} · {report.author?.provider} · {report.author?.model}
            </div>
            {report.boardRole === 'coordinator' ? (
              <div className="text-muted-foreground">Summary of this run’s reports</div>
            ) : report.projectRead === 'checked' ? (
              report.projectChecks?.map((check, i) => (
                <div key={i}>
                  {report.projectChecks!.length > 1 && (
                    <div className="mt-1 font-medium">Call {i + 1}</div>
                  )}
                  <ProjectProof check={check} />
                </div>
              ))
            ) : (
              <div className="text-muted-foreground">
                {report.patchSource && !report.patchSource.baseline
                  ? 'Model skipped · source unavailable'
                  : report.projectRead === 'skipped'
                    ? 'Repository and cloud checks skipped'
                    : 'Project check details unavailable'}
              </div>
            )}
          </div>
        ))}
        <div className="space-y-1 py-2">
          <div className="font-medium">
            Offline tests ·{' '}
            {source
              ? source.repo + ' · ' + source.sha.slice(0, 10)
              : recorded
                ? 'Skipped'
                : 'No receipt'}
          </div>
          {source && (
            <div className="text-muted-foreground">
              {source.baseline
                ? 'Baseline · ' + checkLabel(source.baseline)
                : 'Source unavailable · tests skipped'}
              {draft && (
                <div>
                  Draft {draft.attempt} · {checkLabel(draft.draft)}
                  {draft.reduced && ' · Fewer tests ran'}
                </div>
              )}
              {!draft && source.baseline && <div>No draft retained</div>}
            </div>
          )}
        </div>
        <div className="pt-2">
          <span className="font-medium">
            Slack delivery ·{' '}
            {slack ? slackStatuses[slack.status] : recorded ? 'Skipped' : 'No receipt'}
          </span>
          {slack && (
            <div className="text-muted-foreground">
              {slack.title} · #{slack.channel} · {slack.date}
            </div>
          )}
          {slack?.status === 'verified' && (
            <a
              className="inline-flex min-h-10 items-center gap-1 text-[var(--brand)] underline"
              href={slack.permalink}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open delivery receipt <ArrowUpRight className="size-3" />
            </a>
          )}
        </div>
      </div>
      <p className="pb-3 text-muted-foreground">
        Snapshots show code locations. Offline tests cover the selected files. A Slack receipt
        verifies a post. Deployment and scheduler execution remain unverified.
      </p>
    </details>
  )
}
