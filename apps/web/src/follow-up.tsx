import { useState } from 'react'
import { ChevronDown, Clock3, PauseCircle } from 'lucide-react'
import {
  projectMembers,
  projectNames,
  promptLimit,
  type FollowUp,
  type Workspace,
} from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'

type Props = { state: Workspace; threadId: string; dispatch: Dispatch }
export type Queue = Props & { runId: string | undefined }
const reasons: Record<NonNullable<FollowUp['held']>, string> = {
  stopped: 'The previous reply stopped.',
  failed: 'The previous reply failed.',
  review: 'The previous reply needs your review.',
  restart: 'The server restarted.',
  permission: 'The device that queued this message is no longer paired.',
  project: 'The project settings changed.',
  bot: 'The agent changed.',
  model: 'The model is unavailable.',
  busy: 'The server could not start this message.',
}

export function FollowUpCard(props: Props) {
  const item = props.state.followUps?.find((f) => f.id === props.threadId)
  return item ? <Queued key={item.revision} {...props} item={item} /> : null
}

function Queued({
  state,
  dispatch,
  item,
}: {
  state: Workspace
  dispatch: Dispatch
  item: FollowUp
}) {
  const [expanded, expand] = useState(false)
  const [editing, edit] = useState(false)
  const [value, setValue] = useState(item.prompt)
  const [busy, wait] = useState(false)
  const { id, revision, held, project } = item
  const profile = state.projects?.find((p) => p.id === project)
  const projectVersion = project ? (profile?.version ?? 'initial') : undefined
  const team = project ? projectMembers(project, state.bots, state.projects) : state.bots
  const agent = team.find((bot) => bot.id === item.botId)
  const model = state.providers.find((p) => p.id === item.provider)
  const available = agent && model?.available && model.models.includes(item.model)
  const running = state.threads.some((thread) => thread.id === id && thread.running)
  const Icon = held ? PauseCircle : Clock3
  async function apply(action: 'save' | 'retry' | 'cancel') {
    wait(true)
    if (action === 'save')
      await dispatch({ type: 'followUp.edit', id, revision, prompt: value.trim() })
    else if (action === 'cancel') await dispatch({ type: 'followUp.cancel', id, revision })
    else if (agent)
      await dispatch({ type: 'followUp.retry', id, revision, expectedBot: agent, projectVersion })
    wait(false)
  }
  return (
    <section
      aria-label="Follow-up"
      data-editing={editing ? '' : undefined}
      className="mb-1 max-h-[min(36dvh,calc(var(--available)*0.45))] min-w-0 basis-full overflow-y-auto rounded-2xl border border-indigo-500/20 bg-indigo-500/5 px-2 text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 text-left"
        onClick={() => expand(!expanded)}
      >
        <Icon className="size-4 shrink-0 text-indigo-700 dark:text-indigo-300" />
        <span className="shrink-0 font-medium">{held ? 'On hold' : 'Queued'}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.prompt}</span>
        <ChevronDown className={cn('size-4 shrink-0', expanded && 'rotate-180')} />
      </button>
      {expanded && (
        <div className="space-y-2 px-1 pb-2 wrap-anywhere">
          <p className="text-xs text-muted-foreground">
            {agent?.name ?? item.botName} · {model?.label ?? item.provider} · {item.model}
            {project ? ' · ' + projectNames[project] : ''}
          </p>
          {held && (
            <p>
              {reasons[held]}{' '}
              {available ? 'Review before sending.' : 'The original agent or model is unavailable.'}
            </p>
          )}
          {held && agent && held === 'bot' && (
            <p className="text-xs text-muted-foreground">{agent.role}</p>
          )}
          {held && projectVersion !== item.projectVersion && (
            <p className="text-xs text-muted-foreground">
              Updated project brief · {profile?.brief || 'No brief'}
            </p>
          )}
          {editing ? (
            <>
              <textarea
                className="w-full resize-none rounded-lg border bg-background p-2 text-base"
                aria-label="Edit follow-up"
                rows={3}
                value={value}
                disabled={busy}
                maxLength={promptLimit}
                onChange={(event) => setValue(event.currentTarget.value)}
              />
              {!held && (
                <p className="text-xs text-muted-foreground">
                  The original text is still queued until you save.
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                <Button
                  className="min-h-11"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    edit(false)
                    setValue(item.prompt)
                  }}
                >
                  Discard edits
                </Button>
                <Button
                  className="min-h-11"
                  type="button"
                  disabled={busy || !value.trim() || value.trim() === item.prompt}
                  onClick={() => void apply('save')}
                >
                  Save edit
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="whitespace-pre-wrap">{item.prompt}</p>
              <div className="flex flex-wrap gap-1">
                <Button
                  className="min-h-11"
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => edit(true)}
                >
                  Edit
                </Button>
                <Button
                  className="min-h-11"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void apply('cancel')}
                >
                  Remove
                </Button>
                {held && available && (
                  <Button
                    className="ml-auto min-h-11"
                    type="button"
                    disabled={busy || running}
                    onClick={() => void apply('retry')}
                  >
                    Send now
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
