import { useId, useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import type { SlackRequest } from '@piteser/core'
import { Button } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'

type Observation = NonNullable<SlackRequest['assessment']>['observation']

export function SlackAssessment({
  request,
  dispatch,
}: {
  request: SlackRequest
  dispatch: Dispatch
}) {
  const [expanded, expand] = useState(false)
  const [choice, choose] = useState<Observation>()
  const [busy, wait] = useState(false)
  const name = useId()
  const { id, version, replyVersion, reply, assessment, automatic } = request
  if (!reply) return <p>There is no saved reply to compare. Check the original thread in Slack.</p>
  const checked = assessment && new Date(assessment.at)
  return (
    <section
      aria-label="Slack delivery check"
      className="space-y-2 rounded-2xl border border-indigo-500/20 bg-indigo-500/5 p-3 text-sm wrap-anywhere"
    >
      <h3 className="flex items-center gap-2 font-semibold">
        <ClipboardCheck className="size-4 shrink-0 text-indigo-700 dark:text-indigo-300" />
        {assessment ? 'Your Slack check' : 'Check the original Slack thread'}
      </h3>
      <p className="text-xs text-muted-foreground">
        {automatic ? 'Automatic reply' : 'Approved reply'}
        {replyVersion
          ? ' · Version ' + replyVersion
          : ' · Delivery version ' + (assessment?.version ?? version)}
        <span className="block">
          {request.teamId} · {request.channelId} · Thread {request.threadTs}
        </span>
        {request.messageTs !== request.threadTs && (
          <span>Original mention {request.messageTs}</span>
        )}
      </p>
      <p
        dir="auto"
        className="max-h-40 overflow-y-auto rounded-xl border bg-background p-3 whitespace-pre-wrap"
      >
        {reply}
      </p>
      {assessment && checked ? (
        <>
          <p className="font-medium">
            {assessment.observation === 'found'
              ? 'You found this reply in Slack.'
              : 'You couldn’t find this reply in Slack.'}
          </p>
          <time className="block text-xs text-muted-foreground" dateTime={checked.toISOString()}>
            {checked.toLocaleString()}
          </time>
          <p>
            Slack did not confirm delivery. This records your observation only. Piteser won’t
            resend.
          </p>
        </>
      ) : !expanded ? (
        <>
          <p>Compare the exact reply above with the original thread. Piteser won’t retry.</p>
          <Button
            type="button"
            className="min-h-11 w-full rounded-full"
            onClick={() => expand(true)}
          >
            I checked Slack
          </Button>
        </>
      ) : (
        <>
          <fieldset disabled={busy}>
            <legend className="font-medium">What did you see in the thread?</legend>
            {(['found', 'not_found'] as const).map((value) => (
              <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name={name}
                  className="size-4 accent-indigo-600"
                  checked={choice === value}
                  onChange={() => choose(value)}
                />
                {value === 'found' ? 'I found the reply' : 'I couldn’t find it'}
              </label>
            ))}
          </fieldset>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Saving closes only this delivery check. Slack’s status stays unconfirmed. Nothing will
            be sent. If you’re unsure, leave this check open.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="min-h-11 flex-1 rounded-full"
              variant="outline"
              disabled={busy}
              onClick={() => {
                choose(undefined)
                expand(false)
              }}
            >
              Leave open
            </Button>
            <Button
              type="button"
              className="min-h-11 flex-1 rounded-full"
              disabled={busy || !choice}
              onClick={async () => {
                if (!choice) return
                wait(true)
                try {
                  await dispatch({
                    type: 'slack.assess',
                    id,
                    version,
                    replyVersion,
                    text: reply,
                    observation: choice,
                  })
                } finally {
                  wait(false)
                }
              }}
            >
              Save check
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
