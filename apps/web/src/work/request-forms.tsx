import { useState } from 'react'
import { reference, type Request } from '@piteser/core/request'
import { viewNames, type Receipt } from '../../contract.ts'
import type { WorkRow } from '../../work-contract.ts'
import { Panel } from '../components/ui/controls.tsx'
import { sender } from '../components/message-parts.tsx'
import { useSaveRequest } from './data.ts'
import {
  Actions,
  field,
  suggestion,
  ExpectedResponse,
  WorkPicker,
  type DialogProps,
} from './form-parts.tsx'

export function RequestForm({
  request,
  message,
  sample,
  onSaved,
  onClose,
}: DialogProps & {
  message?: Receipt
  request?: Request
}) {
  const save = useSaveRequest(onSaved)
  return (
    <Panel title={request ? 'Edit request' : 'New request'} onClose={onClose}>
      <form
        className="work-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (save.isPending) return
          const data = new FormData(event.currentTarget)
          const fields = {
            description: field(data, 'description'),
            expectedResponse: field(data, 'expectedResponse') || undefined,
          }
          save.mutate(
            request
              ? { action: 'edit', id: request.id, version: request.version, ...fields }
              : { action: 'create', origin: message && reference(message), ...fields },
          )
        }}
      >
        {message && (
          <strong>
            {sender(message, sample)} · {viewNames[message.source]}
          </strong>
        )}
        <label>
          Description
          <textarea
            name="description"
            rows={4}
            required
            maxLength={1000}
            placeholder="What was requested?"
            defaultValue={request?.description ?? (message && suggestion(message, sample))}
          />
        </label>
        <ExpectedResponse value={request?.expectedResponse} />
        {!request && (
          <p>
            {!message && 'Creates a manual event. '}This request starts as proposed and unassigned.
            No messages will be sent.
          </p>
        )}
        <Actions
          save={save}
          label={request ? 'Save changes' : 'Create request'}
          onClose={onClose}
        />
      </form>
    </Panel>
  )
}

export function AssignForm({
  request,
  unassign,
  onClose,
  onSaved,
}: DialogProps & {
  request: Request
  unassign: boolean
}) {
  const [target, setTarget] = useState<WorkRow>()
  const save = useSaveRequest(onSaved)
  const label = unassign
    ? 'Unassign request'
    : request.workId === null
      ? 'Assign to work'
      : 'Move request'
  return (
    <Panel title={label} onClose={onClose}>
      <form
        className="work-form"
        onSubmit={(event) => {
          event.preventDefault()
          if ((!target && !unassign) || save.isPending) return
          save.mutate({
            action: 'assign',
            id: request.id,
            version: request.version,
            workId: target?.id ?? null,
          })
        }}
      >
        <strong>
          R-{request.id} · {request.description}
        </strong>
        {!target && !unassign ? (
          <WorkPicker exclude={request.workId} onChoose={setTarget} />
        ) : (
          <>
            {target && (
              <>
                <div>
                  W-{target.id} · {target.title}
                </div>
                <button type="button" className="work-text" onClick={() => setTarget(undefined)}>
                  Choose another item
                </button>
              </>
            )}
            <p>
              {request.workId && 'This removes the request from W-' + request.workId + '. '}Its
              status, original event and history will stay intact.
            </p>
            <Actions save={save} label={label} onClose={onClose} />
          </>
        )}
      </form>
    </Panel>
  )
}
