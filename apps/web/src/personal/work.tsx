import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, ListPlus, LockKeyhole, Settings2 } from 'lucide-react'
import type { Draft, Message, Rules, WorkResult } from '@piteser/telegram/personal'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { personal, errorText } from './api.ts'

type Approved = Draft['room']
const ChatFocus = createContext<{ focus?: string | undefined; select: (version?: string) => void }>(
  { select: () => {} },
)

// A one-time destination shared across the Work and Ingestion routes.
// Leave Telegram identifiers out of URLs, router history and browser storage.
export function ChatProvider({ children }: { children: ReactNode }) {
  const [focus, select] = useState<string>()
  return <ChatFocus.Provider value={{ focus, select }}>{children}</ChatFocus.Provider>
}
export function useChatFocus() {
  return useContext(ChatFocus)
}

export function PrivateSource({ token, onClose }: { token: string; onClose: () => void }) {
  const [source, setSource] = useState<{ room: Approved; thread: Message[] }>()
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const { select } = useChatFocus()
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let revision: string | undefined
    async function read() {
      const status = await personal<{ revision?: string }>('/status', undefined, signal)
      if (!status.revision || (revision && status.revision !== revision)) {
        setSource(undefined)
        setError('Access changed. Reopen this source on a paired device.')
        return
      }
      if (revision) return
      revision = status.revision
      const value = await personal<{ room: Approved; thread: Message[] }>(
        '/source',
        { key: token },
        signal,
      )
      if (!signal.aborted) setSource(value)
    }
    function poll() {
      if (document.hidden) {
        controller.abort()
        setSource(undefined)
        setError('Reopen to view this private message.')
        return
      }
      if (!signal.aborted)
        void read().catch((e) => {
          if (!signal.aborted) {
            setSource(undefined)
            setError(errorText(e))
          }
        })
    }
    poll()
    const timer = window.setInterval(poll, 10000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [token])
  return (
    <Panel title="Telegram Personal" onClose={onClose} drawer>
      <div className="personal-agent">
        {error ? (
          <p role="alert">{error}</p>
        ) : source ? (
          <>
            <strong dir="auto">{source.room.name}</strong>
            {source.thread.map((message) => (
              <div className="personal-origin" key={message.id}>
                <p>
                  <bdi>{message.sender}</bdi> · {new Date(message.createdAt).toLocaleString()}
                </p>
                <div className="personal-preview" dir="auto">
                  {message.text || message.attachment?.name}
                </div>
              </div>
            ))}
            <p>
              Original message and up to five recent replies. Opening the chat may mark messages as
              read.
            </p>
            <Button
              variant="solid"
              onClick={() => {
                select(source.room.accessVersion)
                void navigate({ to: '/', search: { source: 'personal' } })
              }}
            >
              Open chat <ArrowRight size={15} />
            </Button>
          </>
        ) : (
          <p role="status">Checking chat access…</p>
        )}
      </div>
    </Panel>
  )
}

export function CreateWork({
  accountId,
  room,
  message,
  compact = false,
}: {
  accountId: string
  room: Approved
  message: Message
  compact?: boolean
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function create() {
    if (busy) return
    setBusy(true)
    try {
      const result = await personal<WorkResult>('/work', {
        accountId,
        roomId: room.id,
        accessVersion: room.accessVersion,
        messageId: message.id,
      })
      await navigate({
        to: '/work',
        search: result.workId ? { id: result.workId } : { view: 'requests', id: result.requestId },
      })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {compact ? (
        <button
          title="Create work"
          aria-label={'Create work from ' + message.sender}
          onClick={() => setOpen(true)}
        >
          <ListPlus size={16} />
        </button>
      ) : (
        <Button size="small" onClick={() => setOpen(true)}>
          <ListPlus size={15} />
          Create work
        </Button>
      )}
      {open && (
        <Panel title="Create work" onClose={() => setOpen(false)}>
          <div className="personal-agent">
            <div className="personal-origin">
              <p>
                <bdi>{room.name}</bdi> · <bdi>{message.sender}</bdi>
              </p>
              <div className="personal-preview" dir="auto">
                {message.text || message.attachment?.name}
              </div>
            </div>
            <p>
              Work gets a private source link. Only paired devices with chat access can open the
              message. If a request already exists, it will open for review.
            </p>
            {error && <p role="alert">{error}</p>}
            <Button variant="solid" disabled={busy} onClick={() => void create()}>
              Create and open work <ArrowRight size={15} />
            </Button>
          </div>
        </Panel>
      )}
    </>
  )
}

const triggers = [
  ['mentions', 'Mentions of my account'],
  ['requests', 'Direct requests in DMs or addressed to me'],
  ['commands', 'Commands starting with /work'],
  ['replies', 'Attach replies to open requests'],
] as const
const modes = [
  ['off', 'Off', 'Create work from individual messages.'],
  ['propose', 'Propose requests', 'Review and accept or decline in Work → Requests.'],
  ['assign', 'Auto-assign', 'Trusted chats only. Create accepted work and assign an owner.'],
] as const

export function ChatSettings({
  accountId,
  room,
  onSaved,
}: {
  accountId: string
  room: Approved
  onSaved: (room: Approved) => void
}) {
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<Rules>(room.rules)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    if (busy) return
    setBusy(true)
    try {
      const result = await personal<{ room: Approved }>('/rules', {
        accountId,
        roomId: room.id,
        accessVersion: room.accessVersion,
        rules: { ...values, owner: values.mode === 'assign' ? values.owner : room.rules.owner },
      })
      setOpen(false)
      onSaved(result.room)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const available = triggers.filter(([key]) => room.type !== 'saved' || key === 'commands')
  return (
    <>
      <Button
        size="small"
        aria-label="Chat permissions"
        title="Chat permissions"
        onClick={() => {
          setValues(room.rules)
          setError('')
          setOpen(true)
        }}
      >
        <Settings2 size={16} />
        <span className="personal-settings-label">Permissions</span>
      </Button>
      {open && (
        <Panel title="Chat permissions" drawer onClose={() => setOpen(false)}>
          <div className="personal-agent personal-rules">
            <div className="personal-rule-title">
              <LockKeyhole size={15} />
              <bdi>{room.name}</bdi> · Approved
            </div>
            <fieldset>
              <legend>New work</legend>
              {modes.map(([mode, label, help]) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="trigger-mode"
                    checked={values.mode === mode}
                    onChange={() => setValues({ ...values, mode })}
                  />
                  <span>
                    {room.type === 'saved' && mode === 'propose' ? 'Create work' : label}
                    <small>
                      {room.type === 'saved' && mode === 'propose'
                        ? 'Create unassigned work from your own commands.'
                        : help}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            {values.mode === 'assign' && (
              <label className="grid gap-1">
                Work owner
                <input
                  type="text"
                  maxLength={80}
                  value={values.owner}
                  onChange={(e) => setValues({ ...values, owner: e.target.value })}
                />
              </label>
            )}
            {values.mode !== 'off' && (
              <>
                <fieldset>
                  <legend>Trigger on</legend>
                  {available.map(([key, label]) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={values[key]}
                        onChange={(e) => setValues({ ...values, [key]: e.target.checked })}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
                <p>
                  {room.type === 'saved'
                    ? 'Your new /work commands create work directly.'
                    : 'Only new messages are checked locally. Work stores a private link and the trigger type.'}{' '}
                  Triggers never call an agent or send a message.
                </p>
              </>
            )}
            <fieldset>
              <legend>Chat tools</legend>
              <label>
                <input
                  type="checkbox"
                  checked={values.context}
                  onChange={(e) => setValues({ ...values, context: e.target.checked })}
                />
                <span>
                  Ask agents<small>Choose eligible context and confirm permission each time.</small>
                </span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={values.write}
                  onChange={(e) => setValues({ ...values, write: e.target.checked })}
                />
                <span>
                  Allow sending<small>Every message and attachment requires your approval.</small>
                </span>
              </label>
            </fieldset>
            <p>Applies to all paired devices. Saving cancels pending drafts for this chat.</p>
            {error && <p role="alert">{error}</p>}
            <Button
              className="personal-save"
              variant="solid"
              onClick={() => void save()}
              disabled={
                busy ||
                (values.mode === 'assign' && !values.owner.trim()) ||
                (values.mode !== 'off' && !available.some(([key]) => values[key]))
              }
            >
              Save permissions
            </Button>
          </div>
        </Panel>
      )}
    </>
  )
}
