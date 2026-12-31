import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { viewNames } from '../../contract.ts'
import {
  intakeKinds,
  intakeSources,
  intakeScope,
  type IntakePage,
  type IntakeScope,
  type SavedPolicy,
} from '../../intake-contract.ts'
import { Panel } from '../components/ui/controls.tsx'
import { Button } from '../components/ui/button.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import { Actions, field } from './form-parts.tsx'
import { useIntakeSave, useIntakeOptions } from './intake-data.ts'

type Source = IntakeScope['source']
const example: Record<Source, string> = {
  github: 'owner/repository or owner/*',
  aws: '123456789012@us-east-1 or 123456789012@*',
  slack: 'workspace:app/channel',
  telegram: 'bot/chat',
  manual: 'Paired manual entries',
  timer: 'Timers set on paired devices',
}
function sourceName(value: Source) {
  return viewNames[value] + (value === 'telegram' || value === 'slack' ? ' Bot' : '')
}
function blank(source: Source): IntakeScope {
  return {
    source,
    kind: '*',
    target: source === 'manual' || source === 'timer' ? 'local' : '',
    includeText: false,
  }
}
function Sources({ scopes }: { scopes: IntakeScope[] }) {
  return (
    <ul>
      {scopes.map((s, i) => (
        <li key={i}>
          <SourceIcon value={s.source} />
          <span>
            {sourceName(s.source)} · {s.target} · {s.kind === '*' ? 'All events' : s.kind} ·{' '}
            {s.includeText ? 'With text' : 'Metadata only'}
          </span>
        </li>
      ))}
    </ul>
  )
}

type Props = { data: IntakePage; onClose: () => void }
function Editor({ data, item, onClose }: Props & { item: SavedPolicy | undefined }) {
  const [scopes, setScopes] = useState<IntakeScope[]>(
    item?.policy.scopes ?? [blank(data.sample ? 'manual' : 'github')],
  )
  const save = useIntakeSave()
  const options = useIntakeOptions()
  const [error, setError] = useState('')
  function update(index: number, change: Partial<IntakeScope>) {
    setScopes((previous) => previous.map((s, i) => (i === index ? { ...s, ...change } : s)))
  }
  return (
    <Panel title={item ? 'Edit intake policy' : 'New intake policy'} onClose={onClose} drawer>
      <form
        className="work-form intake-editor"
        onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const bad = scopes.findIndex((s) => !intakeScope.safeParse(s).success)
          if (bad >= 0) {
            setError('Check source ' + (bad + 1) + '. Use ' + example[scopes[bad]!.source] + '.')
            return
          }
          setError('')
          const policy = {
            project: field(form, 'project'),
            instructions: field(form, 'instructions'),
            hourlyLimit: Number(form.get('limit')),
            scopes,
          }
          save.mutate(
            item
              ? { action: 'edit', id: item.id, version: item.version, policy }
              : { action: 'add', policy },
            { onSuccess: onClose },
          )
        }}
      >
        <label>
          Project
          <input
            name="project"
            list="intake-projects"
            required
            maxLength={80}
            placeholder="Use the project name from Work"
            defaultValue={item?.policy.project}
          />
          <datalist id="intake-projects">
            {options.data?.projects.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <label>
          What deserves attention?
          <textarea
            name="instructions"
            rows={5}
            required
            maxLength={1800}
            defaultValue={item?.policy.instructions}
            placeholder="Flag unresolved customer issues. Watch deployment failures for a retry. Suggest existing Work when the same incident is already tracked."
          />
        </label>
        <label>
          Maximum model calls per hour
          <input
            name="limit"
            type="number"
            min={1}
            max={600}
            required
            defaultValue={item?.policy.hourlyLimit ?? 30}
          />
        </label>
        <p>Additional events wait in the queue. Pausing cancels pending decisions.</p>
        <h3>Eligible sources</h3>
        {scopes.map((scope, i) => (
          <fieldset key={i}>
            <div className="intake-line">
              <label className="grow">
                Source {i + 1}
                <select
                  value={scope.source}
                  onChange={(e) => update(i, blank(e.target.value as Source))}
                >
                  {intakeSources.map((s) => (
                    <option key={s} value={s}>
                      {sourceName(s)}
                    </option>
                  ))}
                </select>
              </label>
              {scopes.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={'Remove source ' + (i + 1)}
                  onClick={() => setScopes(scopes.filter((_, j) => i !== j))}
                >
                  <Trash2 size={15} />
                </Button>
              )}
            </div>
            {scope.source !== 'manual' && scope.source !== 'timer' && (
              <>
                <label>
                  {scope.source === 'github'
                    ? 'Repository or organization'
                    : scope.source === 'aws'
                      ? 'Account and region'
                      : 'Account and chat'}
                  <input
                    required
                    value={scope.target}
                    placeholder={example[scope.source]}
                    maxLength={256}
                    list={'intake-target-' + i}
                    onChange={(e) => update(i, { target: e.target.value })}
                  />
                </label>
                <datalist id={'intake-target-' + i}>
                  {options.data?.targets
                    .filter((t) => t.source === scope.source)
                    .map((t) => (
                      <option key={t.target} value={t.target} />
                    ))}
                </datalist>
                <label>
                  Event type
                  <select value={scope.kind} onChange={(e) => update(i, { kind: e.target.value })}>
                    <option value="*">All events</option>
                    {intakeKinds[scope.source].map((kind) => (
                      <option key={kind} value={kind}>
                        {kind.replaceAll('_', ' ')}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label className="intake-check">
              <input
                type="checkbox"
                checked={scope.includeText}
                onChange={(e) => update(i, { includeText: e.target.checked })}
              />
              Share event text with the intake model
            </label>
          </fieldset>
        ))}
        {scopes.length < 40 && (
          <Button type="button" onClick={() => setScopes([...scopes, blank('github')])}>
            <Plus size={15} />
            Add source
          </Button>
        )}
        <p>
          Only new events qualify after you enable this policy. Personal chats and files stay out of
          intake.
        </p>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        <Actions save={save} label="Save paused" onClose={onClose} />
      </form>
    </Panel>
  )
}

export function PolicyManager({ data, onClose }: Props) {
  const [edit, setEdit] = useState<SavedPolicy | 'new'>()
  const [confirm, setConfirm] = useState<{ item: SavedPolicy; action: 'enable' | 'remove' }>()
  const save = useIntakeSave()
  if (edit)
    return (
      <Editor
        item={edit === 'new' ? undefined : edit}
        data={data}
        onClose={() => setEdit(undefined)}
      />
    )
  if (confirm) {
    const { item, action } = confirm
    const enabling = action === 'enable'
    return (
      <Panel
        title={enabling ? 'Enable intake?' : 'Remove policy?'}
        onClose={() => setConfirm(undefined)}
      >
        <div className="work-form intake-confirm">
          <strong>{item.policy.project}</strong>
          <p>{item.policy.instructions}</p>
          <Sources scopes={item.policy.scopes} />
          {enabling ? (
            <>
              <p>
                Send new matching event metadata, selected text, recent thread context and open
                project Work titles to <strong>{data.model}</strong>. The limit is{' '}
                {item.policy.hourlyLimit} calls per hour.
              </p>
              <p>
                Proposals create shared, unassigned Requests. Work changes require your review.
                Enable only sources you can share.
              </p>
            </>
          ) : (
            <p>Past decisions and Requests will remain available.</p>
          )}
          {save.error && (
            <p className="notice" role="alert">
              {save.error.message}
            </p>
          )}
          <div className="work-actions">
            <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
            <Button
              variant="solid"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(
                  { action, id: item.id, version: item.version },
                  { onSuccess: () => setConfirm(undefined) },
                )
              }
            >
              {enabling ? 'Enable policy' : 'Remove policy'}
            </Button>
          </div>
        </div>
      </Panel>
    )
  }
  return (
    <Panel title="Intake policies" drawer onClose={onClose}>
      <div className="work-form intake-confirm">
        <p>
          Choose sources and describe what matters for each project. Only enabled policies send
          events for review.
        </p>
        {!data.model && (
          <p className="notice">Set PITESER_INTAKE_MODEL on the paired host to enable a policy.</p>
        )}
        <Button onClick={() => setEdit('new')}>
          <Plus size={15} />
          New policy
        </Button>
        {save.error && (
          <p className="notice" role="alert">
            {save.error.message}
          </p>
        )}
        {data.policies.map((item) => (
          <section className="intake-policy" key={item.id}>
            <div className="intake-line">
              <strong>{item.policy.project}</strong>
              <span>{item.enabled ? 'Enabled' : 'Paused'}</span>
            </div>
            <p>{item.policy.instructions}</p>
            <Sources scopes={item.policy.scopes} />
            <p>
              {item.used} of {item.policy.hourlyLimit} calls in the last hour · {item.pending}{' '}
              queued
            </p>
            {item.enabled && item.model !== data.model && (
              <p role="alert">The model changed. Pause and enable again to resume.</p>
            )}
            <div className="intake-line">
              {item.enabled ? (
                <Button
                  size="small"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({ action: 'pause', id: item.id, version: item.version })
                  }
                >
                  Pause
                </Button>
              ) : (
                <>
                  <Button
                    size="small"
                    variant="solid"
                    disabled={!data.model}
                    onClick={() => setConfirm({ item, action: 'enable' })}
                  >
                    Enable
                  </Button>
                  <Button size="small" onClick={() => setEdit(item)}>
                    <Pencil size={13} />
                    Edit
                  </Button>
                  <Button
                    size="small"
                    variant="ghost"
                    onClick={() => setConfirm({ item, action: 'remove' })}
                  >
                    Remove
                  </Button>
                </>
              )}
            </div>
          </section>
        ))}
      </div>
    </Panel>
  )
}
