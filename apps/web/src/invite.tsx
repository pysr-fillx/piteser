import { useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, MessagesSquare, Plus, Trash2 } from 'lucide-react'
import {
  botLabel,
  type Bot,
  type Discussion,
  type Participant,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'
import { AgentAvatar } from './agent-avatar.tsx'
import { ModelPicker } from './model-picker.tsx'
import { Attachments } from './attachments.tsx'

// Board replies keep a snapshot of the role and model, even if the owner
// later changes or removes the bot from the team.
function snapshot({ name, role, provider, model }: Participant): Participant {
  return { name, role, provider, model }
}

function matches(a: Participant, b: Participant) {
  return a.name === b.name && a.role === b.role && a.provider === b.provider && a.model === b.model
}

// Guest participants carry a snapshot, never permissions. Only match a
// roster portrait when the full participant identity is the same.
export function participantId(person: Participant, bots: Bot[]) {
  return bots.find(
    (bot) => matches(person, bot) || matches(person, { ...bot, name: botLabel(bot) }),
  )?.id
}

export function Person({
  id,
  name,
  size = 'size-7',
}: {
  id?: string | undefined
  name: string
  size?: string
}) {
  return <AgentAvatar id={id} name={name} className={size} />
}

export function Invite({
  state,
  post,
  dispatch,
  parentId,
  close,
}: {
  state: Workspace
  post: Discussion
  dispatch: Dispatch
  parentId: string | undefined
  close: () => void
}) {
  const team = state.bots.toSorted((a, b) => Number(a.coordinator) - Number(b.coordinator))
  const target = post.comments.find((comment) => comment.id === parentId)
  const files = (target ?? post).attachments
  const available = (p: Participant) =>
    state.providers.some(
      (r) =>
        r.available &&
        r.id === p.provider &&
        r.models.includes(p.model) &&
        (!files || files.every((file) => r.attachmentTypes?.[p.model]?.includes(file.type))),
    )
  const suggestions = team.filter(available)
  const route = state.providers.find((r) => r.available)
  const [people, set] = useState<Participant[]>(() =>
    post.run && !post.run.delegation
      ? post.run.participants
      : suggestions.slice(0, 2).map(snapshot),
  )
  const [rounds, setRounds] = useState<1 | 2>(post.run?.rounds ?? 1)
  const [edit, setEdit] = useState(-1)
  const [picker, setPicker] = useState(-1)
  const [busy, setBusy] = useState(false)
  const invalid =
    post.running ||
    !people.length ||
    people.some((p) => !available(p) || !p.name.trim() || !p.role.trim())
  const duplicate = new Set(people.map((p) => p.name.trim().toLowerCase())).size !== people.length
  const total = Math.min(6, people.length * rounds)
  function patch(i: number, change: Partial<Participant>) {
    set((previous) => previous.map((p, index) => (index === i ? { ...p, ...change } : p)))
  }
  function add() {
    if (!route) return
    const next = suggestions.find((s) =>
      people.every((p) => p.name.trim().toLowerCase() !== s.name.toLowerCase()),
    )
    setEdit(people.length)
    set([
      ...people,
      next ? snapshot(next) : { name: '', role: '', provider: route.id, model: route.defaultModel },
    ])
  }
  async function start() {
    setBusy(true)
    const ok = await dispatch({
      type: 'discussion.start',
      id: post.id,
      participants: people,
      rounds,
      ...(parentId ? { parentId } : {}),
    })
    if (ok) close()
    else setBusy(false)
  }
  if (picker >= 0) {
    const participant = people[picker]!
    return (
      <Panel title="Choose a model" close={() => setPicker(-1)}>
        <Button size="sm" className="mb-2" variant="ghost" onClick={() => setPicker(-1)}>
          <ArrowLeft />
          Back to {participant.name || 'agents'}
        </Button>
        <ModelPicker
          state={state}
          selection={participant}
          choose={(model) => {
            patch(picker, model)
            setPicker(-1)
          }}
        />
      </Panel>
    )
  }
  return (
    <Panel title="Invite agents" close={close}>
      {target && (
        <blockquote className="mb-3 border-l-2 pl-3 text-sm text-muted-foreground">
          <strong className="text-foreground">
            {target.author ? 'Replying to ' + target.author.name : 'Replying to your comment'}
          </strong>
          <p className="line-clamp-2">{target.body}</p>
        </blockquote>
      )}
      <p className="mb-3 text-sm leading-relaxed text-muted-foreground">
        Agents take turns reading this post and earlier discussion comments. Delegated reports,
        tasks, memories and chats stay private. Use Delegate for project access.
      </p>
      {files && (
        <div className="mb-3 space-y-2">
          <p className="text-sm font-medium">
            Each invited model receives these files from the selected {target ? 'comment' : 'post'}.
          </p>
          <Attachments items={files} />
          {people.some((person) => !available(person)) && (
            <p className="text-sm text-destructive" role="alert">
              Choose a compatible model for every agent.
            </p>
          )}
        </div>
      )}
      <div className="space-y-2">
        {people.map((person, i) => (
          <section key={i} className="rounded-2xl border px-3 py-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                aria-expanded={edit === i}
                onClick={() => setEdit(edit === i ? -1 : i)}
              >
                <Person id={participantId(person, team)} name={person.name} size="size-9" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">
                    {person.name || 'Name this agent'}
                  </span>
                  <span
                    className={cn(
                      'block truncate text-xs text-muted-foreground',
                      !available(person) && 'text-destructive',
                    )}
                  >
                    {available(person)
                      ? person.provider + ' · ' + person.model
                      : 'Choose an available model'}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    'size-4 shrink-0 text-muted-foreground',
                    edit === i && 'rotate-180',
                  )}
                />
              </button>
              {people.length > 1 && (
                <Button
                  aria-label={'Remove ' + person.name}
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    set(people.filter((_, index) => i !== index))
                    setEdit(-1)
                  }}
                >
                  <Trash2 className="text-muted-foreground" />
                </Button>
              )}
            </div>
            {edit === i && (
              <div className="mt-3 grid gap-3 border-t pt-3">
                <label className="section-label">
                  Team bot
                  <select
                    className="field mt-1 h-11 font-normal text-foreground"
                    value={team.find((bot) => matches(bot, person))?.id ?? ''}
                    onChange={(e) => {
                      const bot = team.find((b) => b.id === e.target.value)
                      patch(i, bot ? snapshot(bot) : { name: '', role: '' })
                    }}
                  >
                    <option value="">Custom agent</option>
                    {team.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-xs text-muted-foreground">
                  Edits apply only to this discussion.
                </p>
                <label className="section-label">
                  Name
                  <input
                    className="field mt-1 h-11 font-normal text-foreground"
                    value={person.name}
                    onChange={(e) => patch(i, { name: e.target.value })}
                    maxLength={48}
                  />
                </label>
                <label className="section-label">
                  Perspective
                  <textarea
                    className="field mt-1 resize-y py-2 font-normal text-foreground"
                    rows={3}
                    maxLength={600}
                    value={person.role}
                    onChange={(e) => patch(i, { role: e.target.value })}
                  />
                </label>
                <Button
                  variant="outline"
                  className="w-full min-w-0 justify-between overflow-hidden"
                  onClick={() => setPicker(i)}
                >
                  <span className="truncate">Model · {person.model}</span>
                  <ChevronRight />
                </Button>
              </div>
            )}
          </section>
        ))}
      </div>
      {!route && (
        <p className="text-sm text-muted-foreground">
          Configure a model on the server to invite agents.
        </p>
      )}
      <div className="my-3 flex flex-wrap items-center gap-2">
        {people.length < 4 && route && (
          <Button variant="ghost" className="h-11 px-1.5 has-[>svg]:px-1.5" onClick={add}>
            <Plus />
            Add agent
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm font-medium">Rounds</span>
          <div role="group" aria-label="Rounds" className="flex gap-1 rounded-xl bg-secondary p-1">
            {([1, 2] as const).map((n) => (
              <button
                key={n}
                onClick={() => setRounds(n)}
                className="h-9 w-11 rounded-lg text-sm font-medium aria-pressed:bg-background aria-pressed:shadow-xs"
                aria-pressed={rounds === n}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>
      {duplicate && <p className="text-sm text-destructive">Give each agent a different name.</p>}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Up to {total} model {total === 1 ? 'call' : 'calls'}. Stop at any time.
      </p>
      {post.running && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          This discussion is already running.
        </p>
      )}
      <div className="invite-start sticky bottom-0 bg-background pt-2">
        <Button
          size="lg"
          className="w-full"
          disabled={invalid || busy || duplicate}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => void start()}
        >
          <MessagesSquare />
          Start discussion
        </Button>
      </div>
    </Panel>
  )
}
