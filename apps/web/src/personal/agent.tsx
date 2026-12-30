import { useEffect, useRef, useState } from 'react'
import { Check, LockKeyhole, Sparkles } from 'lucide-react'
import type { DisplayMessage, Draft } from '@piteser/telegram/personal'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { personal, errorText, type Target } from './api.ts'

export function AgentPanel({
  room,
  messages,
  target,
  sample,
  canDraft,
  close,
  onDraft,
}: {
  room: Draft['room']
  messages: DisplayMessage[]
  target: Target
  sample: boolean
  canDraft: boolean
  close: () => void
  onDraft: (draft: Draft) => void
}) {
  const [provider, setProvider] = useState<'cod' | 'claudeo'>('cod')
  const [prompt, setPrompt] = useState('')
  const [consent, setConsent] = useState(false)
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const controller = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => controller.current?.abort(), [])
  const available = messages.flatMap((message) =>
    message.contextVersion ? [{ ...message, contextVersion: message.contextVersion }] : [],
  )
  const context = available.filter((item) => selected.includes(item.contextVersion))
  const stale = context.length !== selected.length
  const ready = !busy && !!prompt.trim() && !stale && (!selected.length || consent)
  function select(next: string[]) {
    setSelected(next)
    setConsent(false)
    setAnswer('')
  }
  async function run(task: 'ask' | 'draft') {
    if (!ready || (task === 'draft' && !canDraft)) return
    const request = new AbortController()
    controller.current = request
    setError('')
    setAnswer('')
    setBusy(true)
    try {
      const result = await personal<{ answer: string } | Draft>(
        '/agent',
        {
          ...target,
          task,
          prompt,
          consent,
          provider,
          accessVersion: room.accessVersion,
          messages: context.map(({ id, contextVersion }) => ({ id, contextVersion })),
        },
        request.signal,
      )
      if (request.signal.aborted) return
      if ('answer' in result) setAnswer(result.answer)
      else onDraft(result)
    } catch (err) {
      if (!request.signal.aborted) setError(errorText(err))
    } finally {
      setBusy(false)
      setConsent(false)
    }
  }
  return (
    <Panel title="Ask agent" onClose={close} drawer>
      <div className="personal-agent">
        <div className="flex items-center gap-2 text-muted">
          <LockKeyhole size={14} />
          <bdi className="truncate">{room.name}</bdi> · Private
        </div>
        <div role="group" aria-label="Provider" className="flex gap-2">
          {(['cod', 'claudeo'] as const).map((id) => (
            <Button
              key={id}
              aria-pressed={provider === id}
              disabled={busy}
              onClick={() => {
                setProvider(id)
                setConsent(false)
                setAnswer('')
              }}
            >
              {provider === id && <Check size={14} />}
              {id}
            </Button>
          ))}
        </div>
        <label className="grid gap-2 font-medium">
          Instructions
          <textarea
            rows={3}
            aria-label="Instructions"
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
            maxLength={2000}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value)
              setAnswer('')
              setConsent(false)
            }}
            placeholder="What did we agree on? Or describe a reply to draft…"
          />
        </label>
        <div className="flex items-center justify-between">
          <strong>Chat context · {selected.length}/10</strong>
          {!!selected.length && (
            <Button size="small" variant="ghost" disabled={busy} onClick={() => select([])}>
              Clear
            </Button>
          )}
        </div>
        {available.length ? (
          <div className="personal-selection">
            {available
              .slice()
              .reverse()
              .map((item) => {
                const checked = selected.includes(item.contextVersion)
                return (
                  <label key={item.contextVersion}>
                    <input
                      type="checkbox"
                      disabled={busy || (!checked && selected.length >= 10)}
                      checked={checked}
                      onChange={() =>
                        select(
                          checked
                            ? selected.filter((key) => key !== item.contextVersion)
                            : [...selected, item.contextVersion],
                        )
                      }
                    />
                    <span>
                      <bdi className="block font-medium">{item.sender}</bdi>
                      <bdi>{item.text}</bdi>
                    </span>
                  </label>
                )
              })}
          </div>
        ) : (
          <p>No eligible text messages in this view.</p>
        )}
        {stale ? (
          <p role="alert">Messages changed. Clear the selection and choose again.</p>
        ) : (
          !!selected.length && (
            <label className="personal-consent">
              <input
                type="checkbox"
                checked={consent}
                disabled={busy}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                {sample ? (
                  'Use these sample messages for this request.'
                ) : (
                  <>
                    A{' '}
                    <a
                      href="https://telegram.org/tos/content-licensing"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Telegram exception
                    </a>{' '}
                    covers this use. Everyone involved has given explicit, informed and ongoing
                    consent to share these messages with {provider}.
                  </>
                )}
              </span>
            </label>
          )
        )}
        <p>
          {sample
            ? 'Simulated agent · No data leaves this demo.'
            : (provider === 'cod' ? 'Codex' : 'claudeo via pool.eopay.xyz') +
              ' receives your instructions' +
              (selected.length
                ? ' and the selected text.'
                : ' only. Leave Telegram content out of your instructions.') +
              ' Drafts always require your approval.'}
        </p>
        {room.rules.write && !canDraft && (
          <p>Clear the composer and reply selection to create a new draft.</p>
        )}
        <div className="flex gap-2">
          <Button variant="solid" disabled={!ready} onClick={() => void run('ask')}>
            <Sparkles size={14} />
            Ask privately
          </Button>
          {room.rules.write && (
            <Button disabled={!ready || !canDraft} onClick={() => void run('draft')}>
              Create draft
            </Button>
          )}
        </div>
        {busy && <div role="status">Waiting for {provider}…</div>}
        {error && (
          <div role="alert" className="op-error">
            {error}
          </div>
        )}
        {answer && (
          <div role="status" className="personal-preview" dir="auto">
            {answer}
          </div>
        )}
      </div>
    </Panel>
  )
}
