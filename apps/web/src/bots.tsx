import { useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Map,
  MessageCircle,
  Pencil,
  Plus,
  ScanSearch,
  Trash2,
  UsersRound,
} from 'lucide-react'
import { bot, botLabel, type Bot, type Model, type Workspace } from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import { Orb } from './welcome.tsx'
import { ModelPicker } from './model-picker.tsx'
import type { Dispatch } from './tools.tsx'

export const coordinator = 'piteser'
// An @ prefix cannot collide with a room ID. Preserve the original Piteser
// draft key for updates from releases without specialist chats.
export const botDraft = (id: string) => (id === coordinator ? '' : '@' + id)
export const available = (state: Workspace, model: Model) =>
  state.providers.some(
    (p) => p.id === model.provider && p.available && p.models.includes(model.model),
  )

export function route(state: Workspace, model: Model) {
  const provider = state.providers.find((p) => p.id === model.provider)
  return (provider?.label ?? model.provider) + ' · ' + model.model
}

export function BotAvatar({
  id,
  name,
  className,
}: {
  id: string
  name: string
  className?: string
}) {
  if (id === coordinator) return <Orb className={cn('size-11', className)} />
  const planner = id === 'planner'
  const reviewer = id === 'reviewer'
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-full text-sm font-semibold',
        planner
          ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200'
          : reviewer
            ? 'bg-teal-100 text-teal-800 dark:bg-teal-400/20 dark:text-teal-200'
            : 'bg-orange-100 text-orange-800 dark:bg-orange-400/15 dark:text-orange-200',
        className,
      )}
    >
      {planner ? (
        <Map className="size-[49%]" />
      ) : reviewer ? (
        <ScanSearch className="size-[49%]" />
      ) : (
        Array.from(name)[0]?.toUpperCase()
      )}
    </span>
  )
}

type Start = (id: string) => void

export function BotShortcuts({
  bots,
  begin,
  manage,
  drafts,
}: {
  bots: Bot[]
  begin: Start
  manage: () => void
  drafts: Record<string, string>
}) {
  return (
    <nav
      aria-label="Chat with a bot"
      className="flex shrink-0 gap-1 overflow-x-auto overscroll-x-contain px-3 pt-1 pb-2 [scrollbar-width:none] [[data-low-height]_&]:hidden"
    >
      {bots.map((item) => (
        <button
          key={item.id}
          type="button"
          title={item.name}
          className="flex w-[63px] shrink-0 flex-col items-center gap-1 rounded-xl px-0.5 py-1.5 text-xs font-medium hover:bg-accent"
          aria-label={'Chat with ' + botLabel(item)}
          onClick={() => begin(item.id)}
        >
          <span className="relative">
            <BotAvatar id={item.id} name={item.name} className="size-10" />
            {drafts[botDraft(item.id)]?.trim() && (
              <Pencil className="absolute -right-1 -bottom-1 size-4 rounded-full bg-background p-0.5" />
            )}
          </span>
          <span className="w-full truncate">{item.name}</span>
        </button>
      ))}
      <button
        type="button"
        aria-label="Manage bots"
        onClick={manage}
        className="flex w-[63px] shrink-0 flex-col items-center gap-1 rounded-xl py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent"
      >
        <span className="grid size-10 place-items-center rounded-full border border-dashed border-muted-foreground/50">
          <UsersRound className="size-5" />
        </span>
        Manage
      </button>
    </nav>
  )
}

type Props = { state: Workspace; dispatch: Dispatch; close: () => void }

function BotEditor({ state, dispatch, close, existing }: Props & { existing: Bot | undefined }) {
  const [name, setName] = useState(existing?.name ?? '')
  const [role, setRole] = useState(existing?.role ?? '')
  const [selection, choose] = useState<Model | undefined>(() =>
    existing ? { provider: existing.provider, model: existing.model } : undefined,
  )
  const [picking, pick] = useState(false)
  const [removing, remove] = useState(false)
  const [busy, setBusy] = useState(false)
  const normalized = name.trim().normalize('NFKC').toLowerCase()
  const duplicate = state.bots.some(
    (b) => b.id !== existing?.id && b.name.normalize('NFKC').toLowerCase() === normalized,
  )
  const validName = bot.shape.name.safeParse(name).success
  const nameError = duplicate
    ? 'This name is taken.'
    : name && !validName
      ? 'Start with a letter. Use one word with letters, numbers, _ or -.'
      : ''
  const offline = selection && !available(state, selection)
  const canSave =
    !busy &&
    selection &&
    !offline &&
    validName &&
    !duplicate &&
    bot.shape.role.safeParse(role).success
  const assigned = existing && state.tasks.some((t) => !t.done && t.botId === existing.id)

  async function save() {
    if (!canSave || !selection) return
    setBusy(true)
    const values = { name: name.trim(), role: role.trim(), ...selection }
    const ok = await dispatch(
      existing
        ? { type: 'bot.update', id: existing.id, ...values }
        : { type: 'bot.create', ...values },
    )
    if (ok) close()
    else setBusy(false)
  }

  if (picking)
    return (
      <Panel key="picker" title="Choose bot model" close={() => pick(false)}>
        <ModelPicker
          state={state}
          selection={selection}
          choose={(next) => {
            choose(next)
            pick(false)
          }}
        />
      </Panel>
    )
  if (existing && removing)
    return (
      <Panel key="remove" title="Remove this bot?" close={() => remove(false)}>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Existing chats with <strong>{existing.name}</strong> become read-only. Past task reports
          are kept.
        </p>
        <div className="mt-5 flex gap-2">
          <Button variant="outline" className="h-11 flex-1" onClick={() => remove(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="h-11 flex-1"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              if (await dispatch({ type: 'bot.delete', id: existing.id })) close()
              else setBusy(false)
            }}
          >
            Remove
          </Button>
        </div>
      </Panel>
    )

  return (
    <Panel key="editor" title={existing ? 'Edit bot' : 'New bot'} close={close}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="block text-sm font-medium">
          Name
          <input
            value={name}
            className="field mt-1.5 h-11"
            required
            maxLength={32}
            disabled={existing?.coordinator}
            autoComplete="off"
            aria-invalid={Boolean(nameError)}
            onChange={(e) => setName(e.target.value)}
            placeholder="Researcher"
          />
        </label>
        {nameError && (
          <p role="status" className="text-sm text-destructive">
            {nameError}
          </p>
        )}
        {existing && state.specialistScopes?.[existing.id] && (
          <ProjectAccess scope={state.specialistScopes[existing.id]!} />
        )}
        <label className="block text-sm font-medium">
          Role
          <textarea
            value={role}
            className="field mt-1.5 block resize-y py-3"
            required
            rows={4}
            maxLength={600}
            onChange={(e) => setRole(e.target.value)}
            placeholder="Explain what this bot should focus on and how to respond."
          />
        </label>
        <div>
          <p className="mb-1.5 text-sm font-medium">Default model</p>
          <button
            className="flex min-h-12 w-full items-center justify-between gap-2 rounded-xl border px-4 py-2 text-left text-sm hover:bg-secondary"
            type="button"
            aria-label="Choose bot model"
            onClick={() => pick(true)}
          >
            <span className="min-w-0">
              {selection ? route(state, selection) : 'Choose a model'}
            </span>
            <ChevronDown className="size-4 shrink-0" />
          </button>
          {offline && (
            <p role="status" className="mt-2 text-sm text-destructive">
              This model is unavailable. Choose another model to save.
            </p>
          )}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {existing?.coordinator
            ? 'Piteser coordinates tasks and handles your Slack messages.'
            : 'Piteser sees this name and role when choosing a specialist. Assigned work uses this model.'}
        </p>
        <Button
          type="submit"
          className="h-12 w-full"
          disabled={!canSave}
          onPointerDown={(e) => e.preventDefault()}
        >
          {existing ? 'Save changes' : 'Create bot'}
        </Button>
      </form>
      {existing && !existing.coordinator && (
        <div className="mt-4 border-t pt-3">
          <Button
            variant="ghost"
            className="h-11 w-full text-destructive"
            disabled={assigned || busy}
            onClick={() => remove(true)}
          >
            <Trash2 />
            Remove bot
          </Button>
          {assigned && (
            <p className="text-center text-xs text-muted-foreground">
              Reassign or finish this bot’s open tasks before removing it.
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}

export function Bots({
  state,
  dispatch,
  close,
  begin,
  choose,
  selected,
}: Props & {
  begin: Start
  choose: boolean
  selected: string
}) {
  const [manage, setManage] = useState(!choose)
  const [editor, edit] = useState<Bot | 'new' | null>(null)
  if (editor)
    return (
      <BotEditor
        state={state}
        dispatch={dispatch}
        existing={editor === 'new' ? undefined : editor}
        close={() => edit(null)}
      />
    )
  return (
    <Panel title={manage ? 'Bots' : 'Choose a bot'} close={close}>
      <p className="mb-3 text-sm leading-relaxed text-muted-foreground">
        {manage
          ? 'Piteser is your Slack coordinator. Chat with one specialist, assign a task or delegate to a team on Board.'
          : 'Each chat belongs to one bot. Switching keeps your draft with its recipient.'}
      </p>
      {state.bots.map((item) => (
        <div key={item.id} className="flex items-center gap-1 border-t py-1">
          <button
            className="flex min-w-0 flex-1 items-start gap-3 rounded-xl px-1 py-3 text-left hover:bg-secondary"
            aria-label={(manage ? 'Edit ' : 'Chat with ') + botLabel(item)}
            onClick={() => (manage ? edit(item) : begin(item.id))}
          >
            <BotAvatar id={item.id} name={item.name} />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{botLabel(item)}</span>
              <span className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{item.role}</span>
              <span
                className={cn(
                  'mt-1 block text-xs',
                  available(state, item) ? 'text-muted-foreground' : 'text-destructive',
                )}
              >
                {route(state, item)}
                {!available(state, item) && ' · Unavailable'}
              </span>
            </span>
            {manage ? (
              <Pencil className="mt-1 size-4 shrink-0 text-muted-foreground" />
            ) : (
              selected === item.id && <Check className="mt-1 size-5 shrink-0" />
            )}
          </button>
          {manage && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={'Start chat with ' + item.name}
              onClick={() => begin(item.id)}
            >
              <MessageCircle className="size-5" />
            </Button>
          )}
        </div>
      ))}
      {manage ? (
        <Button
          className="mt-3 h-11 w-full"
          disabled={state.bots.length >= 24}
          onClick={() => edit('new')}
        >
          <Plus /> {state.bots.length >= 24 ? '24 bot limit reached' : 'New bot'}
        </Button>
      ) : (
        <Button variant="secondary" className="mt-3 h-11 w-full" onClick={() => setManage(true)}>
          Manage bots <ChevronRight />
        </Button>
      )}
    </Panel>
  )
}

export function projectAccess(state: Workspace, id: string) {
  const scope = state.specialistScopes?.[id]
  if (!scope) return ''
  const git = scope.repos.length === 1 ? '1 repository' : scope.repos.length + ' repositories'
  return git + (scope.aws ? ' · CloudWatch counts on request' : ' · AWS off')
}

function ProjectAccess({ scope }: { scope: { repos: string[]; aws: boolean } }) {
  return (
    <details className="rounded-xl border px-3 text-sm">
      <summary className="cursor-pointer py-3 font-medium">
        {scope.repos.length} {scope.repos.length === 1 ? 'repository' : 'repositories'} ·{' '}
        {scope.aws ? 'AWS read-only' : 'AWS off'}
      </summary>
      <div className="space-y-2 pb-3 text-xs text-muted-foreground">
        <p>
          In the paired app, the selected model can receive committed file paths, revisions and
          matching terms. Changing the name or role keeps the same project access.
        </p>
        {scope.aws && (
          <p>Explicit AWS requests can include regional CloudWatch metric alarm counts.</p>
        )}
        <ul className="space-y-1 wrap-anywhere">
          {scope.repos.map((repo) => (
            <li key={repo}>{repo}</li>
          ))}
        </ul>
      </div>
    </details>
  )
}
