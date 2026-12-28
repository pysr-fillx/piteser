import { useState } from 'react'
import { ArrowRight, GitBranch, Sparkles } from 'lucide-react'
import {
  botLabel,
  specialistProject,
  suggestSpecialists,
  type Bot,
  type Discussion,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import { available, BotAvatar, route } from './bots.tsx'
import type { Dispatch } from './tools.tsx'

type Props = {
  state: Workspace
  dispatch: Dispatch
  close: () => void
} & (
  | { post: Discussion; draft?: never; onStarted?: never }
  | {
      post?: never
      draft: { id?: string; title: string; body: string; specialistIds?: string[] }
      onStarted: (id: string) => void
    }
)

function Access({ state, bot, mixed }: { state: Workspace; bot: Bot; mixed: boolean }) {
  const scope = state.specialistScopes?.[bot.id]
  if (!scope) return null
  const { repos, aws } = scope
  return (
    <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
      <GitBranch className="size-3 shrink-0" />
      <span className="wrap-anywhere">
        {repos[0] ?? 'No repository'}
        {repos.length > 1 && ' +' + (repos.length - 1)}
        {aws && (mixed ? ' · AWS off for mixed teams' : ' · AWS read-only')}
      </span>
    </span>
  )
}

export function Delegation({ state, dispatch, close, post, draft, onStarted }: Props) {
  const [title, setTitle] = useState((draft ?? post).title)
  const [body, setBody] = useState((draft ?? post).body)
  const [id] = useState(() => post?.id ?? draft?.id ?? crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  // A roster change on another device must not silently redirect an open handoff.
  // Submit the reviewed snapshots for verification by the coordinator.
  const [bots] = useState(state.bots)
  const coordinator = bots.find((bot) => bot.coordinator)
  const roster = bots.filter((bot) => !bot.coordinator)
  const online = roster.filter((bot) => available(state, bot))
  const fromIds = (ids: string[]) =>
    Array.from(new Set(ids)).flatMap((id) => online.filter((bot) => bot.id === id))
  const suggested = draft?.specialistIds
    ? fromIds(draft.specialistIds)
    : suggestSpecialists(online, title + '\n' + body)
  const ordered = [...suggested, ...roster.filter((bot) => !suggested.some((s) => s.id === bot.id))]
  // Preserve the reviewed team order on retries. A missing specialist is
  // never replaced automatically with someone from a different project.
  const [choice, choose] = useState<Bot[] | null>(() =>
    post?.run?.delegation
      ? fromIds(post.run.delegation.specialists.map((member) => member.id))
      : null,
  )
  const specialists = choice ?? suggested
  const mixed = new Set(specialists.map((bot) => specialistProject(bot.id))).size > 1
  const invalid =
    busy ||
    !title.trim() ||
    !body.trim() ||
    title.length > 200 ||
    body.length > 12000 ||
    post?.running ||
    !coordinator ||
    !available(state, coordinator) ||
    !specialists.length ||
    specialists.length > 3 ||
    specialists.some((bot) => !available(state, bot))

  async function start() {
    if (invalid || !coordinator) return
    setBusy(true)
    const ok = await dispatch({
      type: 'discussion.delegate',
      id,
      specialists,
      coordinator,
      ...(post ? {} : { create: { title, body } }),
    })
    if (ok) {
      close()
      onStarted?.(id)
    } else setBusy(false)
  }

  return (
    <Panel title="Delegate work" close={close}>
      {post ? (
        <div className="border-l-2 pl-3">
          <p className="line-clamp-2 font-medium">{title}</p>
          <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{body}</p>
        </div>
      ) : (
        <div className="board-form grid gap-2">
          <label className="section-label">
            Title
            <input
              className="field mt-1 h-11 text-foreground"
              placeholder="What needs doing?"
              maxLength={200}
              value={title}
              readOnly={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="section-label">
            Brief
            <textarea
              className="field mt-1 resize-y py-2 font-normal text-foreground"
              placeholder="Include the project, goal and constraints…"
              rows={3}
              maxLength={12000}
              value={body}
              readOnly={busy}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        </div>
      )}
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Each agent sees the brief and reports from its project. Piteser
        {coordinator && ' (' + route(state, coordinator) + ')'} summarizes all reports on the Board.
        Files and other comments stay private.
      </p>
      <div className="mt-1 flex min-h-11 items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Team · {specialists.length} of 3</h3>
        {choice && !!suggested.length ? (
          <Button
            variant="ghost"
            className="h-11 px-1 text-xs has-[>svg]:px-1"
            onClick={() => choose(null)}
            disabled={busy}
          >
            <Sparkles className="size-3.5" /> Use Piteser’s picks
          </Button>
        ) : (
          !!suggested.length && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Sparkles className="size-3.5" /> Piteser’s picks
            </span>
          )
        )}
      </div>
      {draft?.specialistIds && suggested.length < draft.specialistIds.length && (
        <p className="mb-2 text-sm text-muted-foreground" role="status">
          Some suggested agents are unavailable. Review the team before starting.
        </p>
      )}
      <div className="divide-y border-y" role="group" aria-label="Specialists">
        {ordered.map((bot) => {
          const index = specialists.findIndex((member) => member.id === bot.id)
          const selected = index !== -1
          const connected = available(state, bot)
          return (
            <button
              key={bot.id}
              type="button"
              className="flex min-h-14 w-full items-center gap-3 py-2 text-left hover:bg-accent disabled:opacity-50"
              aria-label={botLabel(bot)}
              aria-describedby={'access-' + bot.id}
              aria-pressed={selected}
              disabled={busy || (!selected && (!connected || specialists.length >= 3))}
              onClick={() =>
                choose(
                  selected
                    ? specialists.filter((member) => member.id !== bot.id)
                    : [...specialists, bot],
                )
              }
            >
              <BotAvatar id={bot.id} name={bot.name} className="size-8 text-sm" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-sm font-medium">{botLabel(bot)}</span>
                <span id={'access-' + bot.id} className="block text-xs text-muted-foreground">
                  {connected ? route(state, bot) : 'Model unavailable'}
                  <Access state={state} bot={bot} mixed={mixed && selected} />
                </span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-5 shrink-0 place-items-center rounded-full border text-xs font-medium',
                  selected && 'border-primary bg-primary text-primary-foreground',
                )}
              >
                {selected && index + 1}
              </span>
            </button>
          )
        })}
        {!roster.length && (
          <p className="py-3 text-sm text-muted-foreground">Add a specialist in Tools → Bots.</p>
        )}
      </div>
      <div className="invite-start sticky bottom-0 bg-background pt-2">
        {(!coordinator || !available(state, coordinator)) && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            Choose an available model for Piteser in Tools → Bots.
          </p>
        )}
        {post?.running && <p role="status">This post is already running.</p>}
        <Button
          size="lg"
          className="w-full"
          disabled={invalid}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => void start()}
        >
          Start delegation <ArrowRight />
        </Button>
      </div>
    </Panel>
  )
}
