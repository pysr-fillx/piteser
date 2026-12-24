import { useState, type ReactNode } from 'react'
import {
  Check,
  Circle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  FileSearch,
  Inbox,
  ListChecks,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Notebook,
  Search,
  Trash2,
  Unplug,
  X,
} from 'lucide-react'
import {
  describeAction,
  type Approval,
  type Command,
  type Model,
  type Service,
  type Workspace,
} from '@piteser/core'
import { Button, Panel, cn } from '@piteser/ui'
import { Alert, AppearanceSwitch, Notifications, Orb, type Appearance } from './welcome.tsx'
import { UpdateSettings } from './updates.tsx'
import { api, setPaired } from './api.ts'

export type Tool = 'tasks' | 'memory' | 'approvals' | 'search' | 'models' | 'settings'
export type Dispatch = (command: Command) => Promise<boolean>
export const tools = [
  { key: 'tasks', label: 'Tasks', icon: ListChecks },
  { key: 'memory', label: 'Memory', icon: Notebook },
  { key: 'approvals', label: 'Approvals', icon: ClipboardCheck },
  { key: 'search', label: 'Search apps', icon: FileSearch },
] as const
const apps = { github: 'GitHub', notion: 'Notion', gmail: 'Gmail' }
export const sourceLabel = { web: 'Piteser', slack: 'Slack', telegram: 'Telegram' }

export function Empty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-9 text-center text-sm text-muted-foreground [&_svg]:size-7 [&_svg]:opacity-60">
      {icon}
      {children}
    </div>
  )
}

export function ApprovalCard({ item, dispatch }: { item: Approval; dispatch: Dispatch }) {
  const [busy, setBusy] = useState(false)
  const decide = async (approve: boolean) => {
    setBusy(true)
    await dispatch({ type: 'approval.decide', id: item.id, approve })
    setBusy(false)
  }
  return (
    <article className="space-y-3 rounded-2xl border bg-background p-4 text-sm shadow-xs">
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>
          {sourceLabel[item.source]} ·{' '}
          {new Date(item.createdAt).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
          })}
        </span>
        <span
          className={cn(
            'inline-flex items-center gap-1 capitalize',
            item.status === 'pending' && 'text-amber-700 dark:text-amber-300',
            item.status === 'failed' && 'text-destructive',
          )}
        >
          {item.status === 'running' && <LoaderCircle className="size-3 animate-spin" />}
          {item.status === 'pending' ? 'Needs review' : item.status}
        </span>
      </div>
      <p className="font-medium leading-relaxed whitespace-pre-wrap">
        {describeAction(item.action)}
      </p>
      {item.status === 'pending' && (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {item.action.kind === 'search'
              ? 'Sends this query to ' + apps[item.action.service] + '. Results are saved here.'
              : 'This change will be visible to your personal agent.'}
          </p>
          <div className="flex gap-2">
            <Button
              disabled={busy}
              className="flex-1"
              variant="outline"
              onClick={() => void decide(false)}
            >
              <X />
              Deny
            </Button>
            <Button disabled={busy} className="flex-1" onClick={() => void decide(true)}>
              <Check />
              Allow once
            </Button>
          </div>
        </>
      )}
      {item.error && <Alert message={item.error} />}
      {item.results?.length === 0 && <p className="text-muted-foreground">No results found.</p>}
      {item.results?.map((result, index) => (
        <div key={index} className="border-t pt-2">
          {result.url ? (
            <a
              className="underline underline-offset-2"
              target="_blank"
              rel="noreferrer"
              href={result.url}
            >
              {result.title}
            </a>
          ) : (
            result.title
          )}
          {result.detail && <p className="mt-1 text-xs text-muted-foreground">{result.detail}</p>}
        </div>
      ))}
    </article>
  )
}

type Props = { state: Workspace; dispatch: Dispatch }
function Approvals({ state, dispatch }: Props) {
  const pending = state.approvals.filter((a) => a.status === 'pending' || a.status === 'running')
  const previous = state.approvals.filter((a) => !pending.includes(a))
  return (
    <div className="space-y-3">
      {!pending.length && <Empty icon={<Inbox />}>You’re all caught up.</Empty>}
      {pending.map((item) => (
        <ApprovalCard key={item.id} item={item} dispatch={dispatch} />
      ))}
      {!!previous.length && <h3 className="section-label pt-2">History</h3>}
      {previous.map((item) => (
        <ApprovalCard key={item.id} item={item} dispatch={dispatch} />
      ))}
    </div>
  )
}

function PersonalList({ state, dispatch, memory }: Props & { memory: boolean }) {
  const [value, set] = useState('')
  const [removing, remove] = useState('')
  const [busy, setBusy] = useState(false)
  async function add() {
    setBusy(true)
    if (
      await dispatch(
        memory ? { type: 'memory.save', text: value } : { type: 'task.create', title: value },
      )
    )
      set('')
    setBusy(false)
  }
  const items = memory
    ? state.memories
    : state.tasks.toSorted((a, b) => Number(a.done) - Number(b.done))
  return (
    <>
      <form
        className="flex items-center gap-2 pb-3"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input
          className="field h-11"
          value={value}
          required
          maxLength={memory ? 2000 : 300}
          onChange={(e) => set(e.target.value)}
          placeholder={memory ? 'What should I remember?' : 'Add a task'}
        />
        <Button className="h-11" disabled={!value.trim() || busy}>
          {memory ? 'Save' : 'Add'}
        </Button>
      </form>
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        {memory
          ? 'The 25 most recent memories are included in model requests.'
          : 'Up to 30 open tasks are included in model requests.'}
      </p>
      {!items.length && (
        <Empty icon={memory ? <Notebook /> : <ListChecks />}>
          {memory ? 'No saved memories yet.' : 'Your task list is empty.'}
        </Empty>
      )}
      {items.map((item) => {
        const title = 'text' in item ? item.text : item.title
        return (
          <div
            key={item.id}
            className="flex items-center gap-1 border-t py-2 text-[15px] leading-relaxed"
          >
            {'done' in item && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={item.done ? 'Reopen ' + title : 'Complete ' + title}
                onClick={() => void dispatch({ type: 'task.set', id: item.id, done: !item.done })}
              >
                {item.done ? (
                  <CheckCircle2 className="size-5 text-emerald-600" />
                ) : (
                  <Circle className="size-5 text-muted-foreground" />
                )}
              </Button>
            )}
            <p
              className={cn(
                'min-w-0 flex-1 whitespace-pre-wrap',
                'done' in item && item.done && 'text-muted-foreground line-through',
              )}
            >
              {title}
            </p>
            {removing === item.id ? (
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" size="icon" aria-label="Keep" onClick={() => remove('')}>
                  <X />
                </Button>
                <Button
                  variant="destructive"
                  onClick={() =>
                    void dispatch({ type: memory ? 'memory.forget' : 'task.delete', id: item.id })
                  }
                >
                  {memory ? 'Forget' : 'Delete'}
                </Button>
              </div>
            ) : (
              <Button
                size="icon"
                variant="ghost"
                className="text-muted-foreground"
                aria-label={'Remove ' + title}
                onClick={() => remove(item.id)}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        )
      })}
    </>
  )
}

function AppSearch({ state, dispatch, review }: Props & { review: () => void }) {
  const [service, choose] = useState<Service>('github')
  const [query, set] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    if (await dispatch({ type: 'lookup.request', service, query })) review()
    setBusy(false)
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {state.connections.map((app) => (
        <button
          key={app.id}
          type="button"
          disabled={!app.available}
          aria-pressed={service === app.id}
          className="flex w-full items-center gap-3 border-b py-3 text-left disabled:opacity-60"
          onClick={() => choose(app.id)}
        >
          <div className="min-w-0 flex-1">
            <div className="font-medium">{apps[app.id]}</div>
            <div className="text-sm text-muted-foreground">
              {app.available ? app.description : 'Not connected'}
            </div>
          </div>
          {!app.available ? (
            <Unplug className="size-4" />
          ) : service === app.id ? (
            <CheckCircle2 className="size-5" />
          ) : (
            <Circle className="size-5 text-muted-foreground" />
          )}
        </button>
      ))}
      <input
        className="field mt-5 h-12"
        value={query}
        placeholder={'Search ' + apps[service]}
        required
        maxLength={300}
        onChange={(e) => set(e.target.value)}
      />
      <p className="my-3 text-xs leading-relaxed text-muted-foreground">
        You’ll review the exact query before it leaves Piteser. Searches return up to five results.
      </p>
      <Button className="w-full" size="lg" disabled={busy || !query.trim()}>
        Review search <ChevronRight />
      </Button>
    </form>
  )
}

function ModelChooser({
  state,
  selection,
  choose,
}: {
  state: Workspace
  selection: Model | undefined
  choose: (m: Model) => void
}) {
  const [query, set] = useState('')
  const filter = query.trim().toLowerCase()
  const groups = state.providers.map((p) => ({
    ...p,
    models: p.models
      .filter((m) => (p.label + ' ' + p.id + ' ' + m).toLowerCase().includes(filter))
      .toSorted((a, b) => Number(b === p.defaultModel) - Number(a === p.defaultModel)),
  }))
  return (
    <>
      <div className="sticky top-0 z-10 bg-background pb-2">
        <Search className="absolute top-3.5 left-3.5 size-4 text-muted-foreground" />
        <input
          type="search"
          className="field h-11 pl-10"
          placeholder="Find a model or provider"
          value={query}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      <div className="space-y-2 pb-3">
        {groups
          .filter((g) => g.models.length > 0)
          .toSorted((a, b) => Number(a.id === 'codeo') - Number(b.id === 'codeo'))
          .map((p) => (
            <section key={p.id}>
              <h3 className="section-label flex items-center gap-2 py-2">
                <Orb
                  className={cn(
                    'size-[18px]',
                    p.id === 'claude' && 'hue-rotate-145',
                    p.id === 'codeo' && 'hue-rotate-310',
                  )}
                />
                {p.label}
                {p.id === 'codeo' && ' · eopay.xyz'}
              </h3>
              {p.available ? (
                p.models.map((m) => (
                  <button
                    key={m}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-accent aria-pressed:bg-secondary"
                    aria-pressed={selection?.provider === p.id && selection.model === m}
                    onClick={() => choose({ provider: p.id, model: m })}
                  >
                    <span>{m}</span>
                    {selection?.provider === p.id && selection.model === m && (
                      <Check className="size-4 shrink-0" />
                    )}
                  </button>
                ))
              ) : (
                <p className="px-3 py-2 text-sm text-muted-foreground">Not configured</p>
              )}
            </section>
          ))}
      </div>
      {!groups.some((g) => g.models.length) && <Empty icon={<Search />}>No matching models.</Empty>}
    </>
  )
}

function Settings({ state, appearance }: { state: Workspace; appearance: Appearance }) {
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  async function logout() {
    try {
      await api.logout()
      setPaired(false)
    } catch (error) {
      setError((error as Error).message)
    }
  }
  return (
    <div className="space-y-6">
      <section>
        <h3 className="section-label mb-2">Appearance</h3>
        <AppearanceSwitch {...appearance} />
      </section>
      <section>
        <h3 className="section-label mb-2">Notifications</h3>
        <Notifications />
      </section>
      <UpdateSettings />
      <section>
        <h3 className="section-label mb-2">Channels</h3>
        {(['slack', 'telegram'] as const).map((channel) => (
          <div key={channel} className="flex items-center justify-between border-b py-3 text-sm">
            <span className="font-medium">{sourceLabel[channel]}</span>
            <span className="text-muted-foreground">
              {state[channel] ? 'Enabled' : 'Not configured'}
            </span>
          </div>
        ))}
      </section>
      <section>
        <h3 className="section-label mb-2">Personal data</h3>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Piteser saves chats, tasks and approvals on your server. The selected model receives
          recent turns, saved memories and open tasks. Connected app results stay out of model
          requests.
        </p>
      </section>
      {error && <Alert message={error} />}
      {confirm ? (
        <div className="rounded-xl bg-secondary p-3">
          <p className="mb-3 flex gap-2 text-sm">
            <LockKeyhole className="size-4 shrink-0" />
            You’ll need a new code to reconnect.
          </p>
          <div className="flex gap-2">
            <Button className="grow" variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button className="grow" variant="destructive" onClick={() => void logout()}>
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" className="w-full" onClick={() => setConfirm(true)}>
          <LogOut />
          Disconnect this device
        </Button>
      )}
    </div>
  )
}

export function ToolPanel({
  tool,
  open,
  state,
  dispatch,
  appearance,
  selection,
  choose,
}: Props & {
  tool: Tool
  open: (key: Tool | null) => void
  appearance: Appearance
  selection: Model | undefined
  choose: (value: Model) => void
}) {
  const title =
    tools.find((t) => t.key === tool)?.label ??
    (tool === 'settings' ? 'Settings' : 'Choose a model')
  return (
    <Panel title={title} close={() => open(null)}>
      {tool === 'settings' ? (
        <Settings state={state} appearance={appearance} />
      ) : tool === 'models' ? (
        <ModelChooser state={state} selection={selection} choose={choose} />
      ) : tool === 'approvals' ? (
        <Approvals state={state} dispatch={dispatch} />
      ) : tool === 'search' ? (
        <AppSearch state={state} dispatch={dispatch} review={() => open('approvals')} />
      ) : (
        <PersonalList state={state} dispatch={dispatch} memory={tool === 'memory'} />
      )}
    </Panel>
  )
}
