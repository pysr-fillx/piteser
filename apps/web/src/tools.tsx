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
  Trash2,
  Unplug,
  UsersRound,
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
import { Alert, AppearanceSwitch, Notifications, type Appearance } from './welcome.tsx'
import { Report, TaskItem, Tasks } from './tasks.tsx'
import { available, Bots } from './bots.tsx'
import { ModelPicker } from './model-picker.tsx'
import { Telegram } from './telegram.tsx'
import { ChannelFiles } from './channel-files.tsx'
import { UpdateSettings } from './updates.tsx'
import { api, setPaired } from './api.ts'

export type Tool =
  | 'channel-files'
  | 'telegram'
  | 'bots'
  | 'recipients'
  | 'tasks'
  | 'memory'
  | 'approvals'
  | 'search'
  | 'models'
  | 'settings'
export type Dispatch = (command: Command) => Promise<boolean>
export const tools = [
  { key: 'tasks', label: 'Tasks', icon: ListChecks },
  { key: 'bots', label: 'Bots', icon: UsersRound },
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

export function ApprovalCard({ item, state, dispatch }: Props & { item: Approval }) {
  const delegate = item.action.kind === 'delegate' ? item.action.bot : undefined
  const task = item.taskId && state.tasks.find((task) => task.id === item.taskId)
  const archived = task && task.workHistory?.find((run) => run.approvalId === item.id)
  const current = delegate && state.bots.find((b) => b.id === delegate.id)
  const changed =
    delegate &&
    (!current ||
      current.name !== delegate.name ||
      current.role !== delegate.role ||
      current.provider !== delegate.provider ||
      current.model !== delegate.model)
  const warning = changed
    ? 'This bot changed or was removed. Deny the request and ask Piteser again.'
    : delegate && !available(state, delegate)
      ? 'This bot’s model is unavailable.'
      : undefined
  const [busy, setBusy] = useState(false)
  const decide = async (approve: boolean) => {
    setBusy(true)
    await dispatch({
      type: 'approval.decide',
      id: item.id,
      approve,
      ...(delegate && approve ? { confirmDelegation: true } : {}),
    })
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
      {delegate && (
        <div className="rounded-xl bg-secondary px-3 py-2 text-sm">
          <p className="font-semibold">{delegate.name}’s role</p>
          <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{delegate.role}</p>
        </div>
      )}
      {item.status === 'pending' && (
        <>
          {warning ? (
            <Alert message={warning} />
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {item.action.kind === 'search'
                ? 'Sends this query to ' + apps[item.action.service] + '. Results are saved here.'
                : delegate
                  ? 'Allow once to create the task and send its title and the role above to this model. You review the report and mark the task done.'
                  : 'This change will be visible to your personal agent.'}
            </p>
          )}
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
            <Button
              disabled={busy || Boolean(warning)}
              className="flex-1"
              onClick={() => void decide(true)}
            >
              <Check />
              Allow once
            </Button>
          </div>
        </>
      )}
      {task &&
        (task.work?.approvalId === item.id ? (
          <TaskItem key={task.id} state={state} dispatch={dispatch} task={task} />
        ) : archived ? (
          <Report state={state} work={archived} previous />
        ) : (
          <p className="text-muted-foreground">Open Tasks for the latest assignment.</p>
        ))}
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
        <ApprovalCard key={item.id} item={item} state={state} dispatch={dispatch} />
      ))}
      {!!previous.length && <h3 className="section-label pt-2">History</h3>}
      {previous.map((item) => (
        <ApprovalCard key={item.id} item={item} state={state} dispatch={dispatch} />
      ))}
    </div>
  )
}

function Memories({ state, dispatch }: Props) {
  const [value, set] = useState('')
  const [removing, remove] = useState('')
  const [busy, setBusy] = useState(false)
  async function add() {
    setBusy(true)
    if (await dispatch({ type: 'memory.save', text: value })) set('')
    setBusy(false)
  }
  const items = state.memories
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
          maxLength={2000}
          onChange={(e) => set(e.target.value)}
          placeholder="What should I remember?"
        />
        <Button className="h-11" disabled={!value.trim() || busy}>
          Save
        </Button>
      </form>
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        The 25 most recent memories are included in Piteser requests.
      </p>
      {!items.length && <Empty icon={<Notebook />}>No saved memories yet.</Empty>}
      {items.map((item) => {
        return (
          <div
            key={item.id}
            className="flex items-center gap-1 border-t py-2 text-[15px] leading-relaxed"
          >
            <p className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</p>
            {removing === item.id ? (
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" size="icon" aria-label="Keep" onClick={() => remove('')}>
                  <X />
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => void dispatch({ type: 'memory.forget', id: item.id })}
                >
                  Forget
                </Button>
              </div>
            ) : (
              <Button
                size="icon"
                variant="ghost"
                className="text-muted-foreground"
                aria-label={'Remove ' + item.text}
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
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="section-label">Channels</h3>
          <span className="rounded-full bg-secondary px-2.5 py-1 text-xs font-medium">
            {state.slack || state.telegram ? 'Web and messaging' : 'Web only'}
          </span>
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">
          This status covers the current server process. A bot running separately can still be
          online.
        </p>
        {(['slack', 'telegram'] as const).map((channel) => (
          <div key={channel} className="flex items-center justify-between border-b py-3 text-sm">
            <span className="font-medium">{sourceLabel[channel]}</span>
            <span className="text-muted-foreground">
              {state[channel]
                ? channel === 'slack'
                  ? 'Enabled · Bot messages'
                  : 'Enabled · Bot messages'
                : 'Off in this process'}
            </span>
          </div>
        ))}
        {state.slack && (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Message the Slack bot directly to talk to Piteser. It can’t search your Slack workspace.
          </p>
        )}
      </section>
      <section>
        <h3 className="section-label mb-2">Personal data</h3>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Piteser stores your rooms, bots, Board, tasks, memories and approvals on your server.
          Connected app results stay out of model requests.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          <strong>Chats with Piteser.</strong> A room’s model receives recent messages, saved
          memories and open tasks.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          <strong>Specialists.</strong> Each bot receives its role and its own room history.
          Assigned work includes only the task title and the specialist’s role.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Agents invited to the Board receive the post and relevant comments. Your rooms, tasks and
          memories stay private from those agents.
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
  conversationId,
  botId,
  begin,
  open,
  state,
  dispatch,
  appearance,
  selection,
  choose,
}: Props & {
  tool: Tool
  conversationId: string | undefined
  botId: string
  begin: (id: string) => void
  open: (key: Tool | null) => void
  appearance: Appearance
  selection: Model | undefined
  choose: (value: Model) => void
}) {
  if (tool === 'telegram') return <Telegram close={() => open(null)} />
  if (tool === 'channel-files')
    return <ChannelFiles initial={conversationId} close={() => open(null)} />
  if (tool === 'bots' || tool === 'recipients')
    return (
      <Bots
        state={state}
        dispatch={dispatch}
        close={() => open(null)}
        selected={botId}
        begin={begin}
        choose={tool === 'recipients'}
      />
    )
  const title =
    tools.find((t) => t.key === tool)?.label ??
    (tool === 'settings' ? 'Settings' : 'Choose a model')
  return (
    <Panel title={title} close={() => open(null)}>
      {tool === 'settings' ? (
        <Settings state={state} appearance={appearance} />
      ) : tool === 'models' ? (
        <ModelPicker state={state} selection={selection} choose={choose} />
      ) : tool === 'approvals' ? (
        <Approvals state={state} dispatch={dispatch} />
      ) : tool === 'search' ? (
        <AppSearch state={state} dispatch={dispatch} review={() => open('approvals')} />
      ) : tool === 'tasks' ? (
        <Tasks state={state} dispatch={dispatch} />
      ) : (
        <Memories state={state} dispatch={dispatch} />
      )}
    </Panel>
  )
}
