import { useState } from 'react'
import { CheckCheck, FileSearch, MessageSquareReply } from 'lucide-react'
import { domainPath } from '@piteser/core/operations'
import type { IntakeDetail } from '@piteser/core/operations/intake'
import type { DeliveryReview } from '@piteser/core/operations/review'
import { Button, Panel } from '@piteser/ui'
import { api } from './api.ts'
import type { Dispatch } from './tools.tsx'

export type DeliveryPanel = { kind: 'delivery'; target: DeliveryReview; detail: IntakeDetail }

// Look up the exact admitted turn through the same paired query as Intake.
// The host gets no provider address and can record only an observation.
export async function resolveDelivery(target: DeliveryReview): Promise<DeliveryPanel | undefined> {
  const { id, threadId: thread, source, revision } = target
  const result = await api.directReceipt(thread, id)
  const detail = result.view === 'source' && result.detail
  if (
    !detail ||
    !detail.work ||
    detail.item.source !== source ||
    detail.item.role !== 'dm' ||
    detail.origin.kind !== 'thread' ||
    detail.origin.threadId !== thread ||
    detail.origin.turnId !== id
  )
    return
  const delivery = detail.assignment?.delivery
  const check = delivery?.check
  if (
    !delivery?.unknown ||
    check?.revision !== revision ||
    check.id !== thread ||
    check.entry !== id
  )
    return
  return { kind: 'delivery', target, detail }
}

export function DirectReplyReview({
  selection,
  dispatch,
  close,
}: {
  selection: DeliveryPanel
  dispatch: Dispatch
  close: () => void
}) {
  const {
    target: { id, threadId: thread, source, revision },
    detail,
  } = selection
  const [observation, setObservation] = useState<'found' | 'absent'>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const label = source === 'slack' ? 'Slack' : 'Telegram'
  const origin =
    domainPath('intake') + '?' + new URLSearchParams({ kind: 'thread', id: thread, entry: id })
  async function save() {
    if (!observation || busy || saved) return
    setBusy(true)
    const ok = await dispatch({
      type: 'delivery.assess',
      source,
      threadId: thread,
      id,
      revision,
      observation,
    })
    setBusy(false)
    setSaved(ok)
    setFailed(!ok)
  }
  return (
    <Panel title="Review delivery" close={close}>
      <div className="grid gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
          <MessageSquareReply className="size-4" aria-hidden />
          {label} DM · #{revision}
          <time
            className="ml-auto text-xs font-normal text-muted-foreground"
            dateTime={new Date(detail.item.at).toISOString()}
          >
            {new Date(detail.item.at).toLocaleString()}
          </time>
        </div>
        <div className="grid max-h-64 gap-2 overflow-auto rounded-xl border px-3 py-2 text-sm wrap-anywhere">
          <h3 className="text-xs font-medium text-muted-foreground">Your message</h3>
          <p className="whitespace-pre-wrap">{detail.message}</p>
          <h3 className="border-t pt-2 text-xs font-medium text-muted-foreground">
            Generated reply
          </h3>
          <p className="whitespace-pre-wrap">{detail.response || 'No preview available'}</p>
        </div>
        {saved ? (
          <p role="status" className="flex gap-2 rounded-xl bg-secondary p-3">
            <CheckCheck className="size-4 shrink-0" aria-hidden />
            {observation === 'found'
              ? 'Recorded that you saw the reply.'
              : 'Recorded that you could not find the reply.'}{' '}
            Provider confirmation is still unknown.
          </p>
        ) : (
          <>
            <p>
              {label} did not confirm delivery. Check the original conversation before recording
              what you saw. This closes only this check and sends nothing.
            </p>
            <fieldset className="grid gap-1.5" disabled={busy || failed}>
              <legend className="mb-2 font-semibold">What did you find in {label}?</legend>
              {(['found', 'absent'] as const).map((value) => (
                <label
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 has-checked:bg-secondary"
                  key={value}
                >
                  <input
                    name="observation"
                    type="radio"
                    checked={observation === value}
                    onChange={() => setObservation(value)}
                  />
                  {value === 'found' ? 'I saw the reply' : 'I could not find the reply'}
                </label>
              ))}
            </fieldset>
            {failed && (
              <p role="alert">
                Could not record this check. Reopen the message in Intake to see its latest status.
              </p>
            )}
            <Button disabled={!observation || busy || failed} onClick={() => void save()}>
              <FileSearch aria-hidden />
              {busy ? 'Saving…' : 'Record check'}
            </Button>
          </>
        )}
        <Button asChild variant="outline">
          <a href={origin}>View message in Intake</a>
        </Button>
      </div>
    </Panel>
  )
}
