import { useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  Trash2,
  UsersRound,
} from 'lucide-react'
import { bot, botLabel, type Bot, type Model, type ProjectKey, type Workspace } from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import {
  liveChecks,
  projectScope,
  toolAccess,
  type ProjectScope,
  type ToolAccess,
} from './agent-access.ts'
import { AgentAvatar as BotAvatar } from './agent-avatar.tsx'
import { ModelPicker } from './model-picker.tsx'
import type { Dispatch } from './tools.tsx'

export const coordinator = 'piteser'
// An @ prefix cannot collide with a room ID. Preserve the original Piteser
// draft key for updates from releases without specialist chats.
export const botDraft = (id: string, project?: ProjectKey) =>
  project ? '@project:' + project + ':' + id : id === coordinator ? '' : '@' + id
export const available = (state: Workspace, model: Model) =>
  state.providers.some(
    (p) => p.id === model.provider && p.available && p.models.includes(model.model),
  )

export function route(state: Workspace, model: Model) {
  const provider = state.providers.find((p) => p.id === model.provider)
  return (provider?.label ?? model.provider) + ' · ' + model.model
}

export { BotAvatar }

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
          title={botLabel(item)}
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
          <span className="w-full overflow-hidden text-[11px] leading-tight text-ellipsis">
            {botLabel(item)}
          </span>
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
  const [expanded, expand] = useState('')
  const [search, filter] = useState('')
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

  const query = search.trim().toLowerCase()
  const catalog = toolAccess(state)
  const visible = state.bots
    .map((item) => ({
      item,
      access: catalog.filter((tool) => tool.agents.includes(item)),
      scope: projectScope(state, item),
    }))
    .filter(
      ({ item, access, scope }) =>
        !query ||
        [
          botLabel(item),
          item.name,
          item.model,
          ...access.map((tool) => tool.label),
          ...(scope?.repos ?? []),
        ].some((field) => field.toLowerCase().includes(query)),
    )
  return (
    <Panel title={manage ? 'Agents' : 'Choose a bot'} close={close}>
      {manage ? (
        <>
          <p className="text-sm text-muted-foreground">
            Select an agent to see its knowledge and tools.
          </p>
          <label className="relative my-3 block">
            <Search className="pointer-events-none absolute left-3.5 top-3.5 size-4 text-muted-foreground" />
            <input
              type="search"
              className="field h-11 pl-10"
              aria-label="Find an agent"
              placeholder="Agent, tool or repository"
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
          </label>
        </>
      ) : (
        <p className="mb-3 text-sm leading-relaxed text-muted-foreground">
          Each chat belongs to one bot. Switching keeps your draft with its recipient.
        </p>
      )}
      {!visible.length && (
        <p role="status" className="py-5 text-center text-sm text-muted-foreground">
          No matching agents.
        </p>
      )}
      {visible.map(({ item, access, scope }) => {
        const show = manage && expanded === item.id
        const label = botLabel(item)
        return (
          <div key={item.id} className="border-t">
            <div className="flex items-center gap-1 py-1">
              <button
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl py-2.5 text-left hover:bg-secondary"
                aria-label={(manage ? 'Access for ' : 'Chat with ') + label}
                aria-expanded={manage ? show : undefined}
                onClick={() => (manage ? expand(show ? '' : item.id) : begin(item.id))}
              >
                <BotAvatar id={item.id} name={item.name} className="size-10" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold wrap-anywhere">{label}</span>
                  <span
                    className={cn(
                      'mt-0.5 block text-[13px] leading-snug text-muted-foreground wrap-anywhere',
                      manage ? 'line-clamp-1' : 'line-clamp-2',
                    )}
                  >
                    {item.role}
                  </span>
                  <span
                    className={cn(
                      'mt-1 block text-xs wrap-anywhere',
                      available(state, item) ? 'text-muted-foreground' : 'text-destructive',
                    )}
                  >
                    {show || !manage
                      ? route(state, item)
                      : scope
                        ? scope.repos.length +
                          (scope.repos.length === 1 ? ' repo' : ' repos') +
                          (scope.aws || scope.cup ? ' · AWS limited' : ' · AWS off') +
                          (scope.github ? ' · GitHub' : '')
                        : access.length + ' tools'}
                    {!available(state, item) && ' · Unavailable'}
                  </span>
                </span>
                {manage ? (
                  <ChevronDown
                    className={cn('size-4 shrink-0 text-muted-foreground', show && 'rotate-180')}
                  />
                ) : (
                  selected === item.id && <Check className="mt-1 size-5 shrink-0" />
                )}
              </button>
              {manage && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={'Edit ' + label}
                    onClick={() => edit(item)}
                  >
                    <Pencil className="size-4 text-muted-foreground" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={'Start chat with ' + item.name}
                    onClick={() => begin(item.id)}
                  >
                    <MessageCircle className="size-5" />
                  </Button>
                </>
              )}
            </div>
            {show && <AgentAccess state={state} item={item} access={access} />}
          </div>
        )
      })}
      {manage ? (
        <Button
          className="mt-3 h-11 w-full"
          disabled={state.bots.length >= 24}
          onClick={() => {
            filter('')
            edit('new')
          }}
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
  const checks = liveChecks(scope)
  return (
    git +
    (scope.aws ? ' · CloudWatch counts on request' : scope.cup ? '' : ' · AWS off') +
    (checks ? ' · ' + checks : '')
  )
}

function ProjectAccess({ scope }: { scope: ProjectScope }) {
  const checks = liveChecks(scope)
  return (
    <details className="rounded-xl border px-3 text-sm">
      <summary className="cursor-pointer py-3 font-medium">
        {scope.repos.length} {scope.repos.length === 1 ? 'repository' : 'repositories'} ·{' '}
        {scope.aws || scope.cup ? 'AWS read-only' : 'AWS off'}
        {scope.github && ' · GitHub read-only'}
      </summary>
      <div className="space-y-2 pb-3 text-xs text-muted-foreground">
        <p>
          In the paired app, the selected model can receive committed file paths, revisions and
          matching terms. Changing the name or role keeps the same project access.
        </p>
        {scope.aws && (
          <p>
            Explicit AWS requests can include regional CloudWatch metric alarm counts
            {scope.privateResearch
              ? ', including in private Slack investigations'
              : ' in the paired app'}
            .
          </p>
        )}
        {checks && (
          <p>
            Related questions can include read-only results from {checks}.
            {scope.privateResearch &&
              ' Private Slack investigations can also use these checks. You approve each reply.'}
          </p>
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

function AgentAccess({
  state,
  item,
  access,
}: {
  state: Workspace
  item: Bot
  access: ToolAccess[]
}) {
  const scope = projectScope(state, item)
  const chatAccess = item.coordinator
    ? 'Recent chat messages, relevant memories, open tasks and agent roles. Each search requires your approval. Search results stay out of model requests.'
    : 'Recent messages in this chat, assigned task titles and shared Board context. Your personal memories and other chats stay private.'
  return (
    <section
      aria-label={botLabel(item) + ' access'}
      className="mb-3 rounded-2xl bg-secondary px-3.5 py-3 text-[13px] leading-relaxed wrap-anywhere"
    >
      <details className="group mb-3 border-b">
        <summary className="flex min-h-10 cursor-pointer items-center justify-between gap-2 font-semibold [&::-webkit-details-marker]:hidden">
          Role instructions
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-180" />
        </summary>
        <p className="pb-3 whitespace-pre-wrap text-muted-foreground">{item.role}</p>
      </details>
      <h3 className="font-semibold">Knowledge</h3>
      <p className="mt-1 text-muted-foreground">{chatAccess}</p>
      {!!scope?.repos.length && (
        <>
          <h4 className="mt-3 font-medium">Read-only repositories</h4>
          <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
            {scope.repos.map((repo) => (
              <li key={repo} className="font-mono">
                {repo}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="mt-3 font-semibold">Tools and access</h3>
      <p className="mb-1 text-xs text-muted-foreground">
        Roles describe expertise. Only the tools below are configured.
      </p>
      {access.map(({ id, label, mode, detail }) => (
        <details key={id} className="group border-b last:border-0">
          <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 py-2 [&::-webkit-details-marker]:hidden">
            <span className="grow font-medium">{label}</span>
            <span className="text-right text-xs text-muted-foreground">{mode}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-180" />
          </summary>
          <p className="pb-2 text-xs leading-relaxed text-muted-foreground">{detail}</p>
          {id === 'patch' &&
            scope?.workspaces?.map((w) => (
              <p key={w.repo + w.sha + w.root} className="pb-2 text-xs">
                {w.repo} · {w.files.length} eligible files
              </p>
            ))}
        </details>
      ))}
    </section>
  )
}
