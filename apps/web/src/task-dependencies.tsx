import { useState } from 'react'
import { Check, ChevronRight, GitPullRequest } from 'lucide-react'
import { activeTask, projectNames, type Task, type TaskGraph } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'

export function DependencyPicker({
  items,
  ids,
  choose,
  disabled,
}: {
  items: Task[]
  ids: string[]
  choose: (ids: string[]) => void
  disabled: boolean
}) {
  const selected = new Set(ids)
  const missing = ids.filter((id) => !items.some((task) => task.id === id))
  return (
    <fieldset className="space-y-1" disabled={disabled}>
      <legend className="pb-1 text-xs text-muted-foreground">
        Complete these tasks first. Unblocking a task never starts it automatically.
      </legend>
      <div className="max-h-56 divide-y overflow-y-auto rounded-xl border bg-background px-3">
        {missing.map((id) => (
          <label key={id} className="flex min-h-11 items-center gap-2 text-sm text-destructive">
            <input
              type="checkbox"
              checked
              onChange={() => choose(ids.filter((item) => item !== id))}
            />
            Unavailable task · remove this link
          </label>
        ))}
        {items.map(({ id, title, done }) => (
          <label key={id} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-[var(--brand)]"
              checked={selected.has(id)}
              disabled={ids.length >= 32 && !selected.has(id)}
              onChange={(event) =>
                choose(event.target.checked ? [...ids, id] : ids.filter((item) => item !== id))
              }
            />
            <span className="min-w-0 flex-1 py-2 break-words">{title}</span>
            {done && <Check aria-label="Done" className="size-4 shrink-0 text-[var(--positive)]" />}
          </label>
        ))}
        {!items.length && !ids.length && (
          <p className="py-3 text-sm text-muted-foreground">No eligible tasks in this list.</p>
        )}
      </div>
    </fieldset>
  )
}

export function TaskDependencies({
  task,
  tasks,
  graph,
  disabled,
  dispatch,
  open,
}: {
  task: Task
  tasks: Task[]
  graph: TaskGraph
  disabled: boolean
  dispatch: Dispatch
  open?: ((id: string) => void) | undefined
}) {
  const [editing, edit] = useState<{ version: string; ids: string[] }>()
  const [saving, save] = useState(false)
  const version = task.dependencyVersion ?? 'initial'
  const stale = editing && editing.version !== version
  const children = graph.dependents(task)
  const parents = graph.dependencies(task)
  const waiting = parents.filter((parent) => !parent?.done)
  const canEdit = !task.done && !activeTask(task)
  const excluded = editing && graph.excluded(task)
  const options = editing
    ? tasks.filter((item) => item.project === task.project && !excluded?.has(item.id))
    : []
  const changed =
    editing &&
    (editing.ids.length !== parents.length ||
      editing.ids.some((id) => !task.dependsOn?.includes(id)))
  const editable =
    canEdit &&
    !task.unavailableDependencyCount &&
    (parents.length > 0 ||
      tasks.some((item) => item.project === task.project && item.id !== task.id))
  function begin() {
    edit({ version, ids: task.dependsOn ?? [] })
  }
  async function update() {
    if (!editing || !editable || saving || stale) return
    save(true)
    if (
      await dispatch({
        type: 'task.dependencies',
        id: task.id,
        expectedDependencies: editing.version,
        dependsOn: editing.ids,
      })
    )
      edit(undefined)
    save(false)
  }
  function link(item: Task | undefined) {
    if (!item) return 'Unavailable dependency'
    return open ? (
      <button
        className="inline-flex min-h-10 items-center text-left text-[var(--brand)]"
        onClick={() => open(item.id)}
      >
        {item.title}
        <ChevronRight className="size-3 shrink-0" />
      </button>
    ) : (
      item.title
    )
  }
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2">
        {task.project && (
          <span className="text-muted-foreground">{projectNames[task.project]}</span>
        )}
        {canEdit && (
          <span
            className={cn(
              'font-medium',
              waiting.length ? 'text-[var(--warning)]' : 'text-[var(--positive)]',
            )}
          >
            {waiting.length ? 'Blocked' : 'Ready'}
          </span>
        )}
        {parents.length > 0 && (
          <span className="text-muted-foreground">
            {parents.length - waiting.length} of {parents.length} done
          </span>
        )}
        {editable && (
          <button
            type="button"
            disabled={disabled || saving}
            className="ml-auto inline-flex min-h-10 items-center gap-1 font-medium text-[var(--brand)]"
            aria-expanded={!!editing}
            onClick={() => (editing ? edit(undefined) : begin())}
          >
            <GitPullRequest className="size-3.5" />
            Dependencies
          </button>
        )}
      </div>
      {waiting.length > 0 && (
        <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
          <span className="text-muted-foreground">Waiting for</span>
          <ul>
            {waiting.map((parent, i) => (
              <li key={parent?.id ?? i}>{link(parent)}</li>
            ))}
          </ul>
        </div>
      )}
      {children.length > 0 && (
        <div className="text-muted-foreground">
          Needed by{' '}
          {children.map((child, i) => (
            <span key={child.id}>
              {i > 0 && ', '}
              {link(child)}
            </span>
          ))}
          {task.done && !graph.canReopen(task) && <div>Stop or reopen these tasks first.</div>}
        </div>
      )}
      {!!task.unavailableDependencyCount && (
        <p className="text-muted-foreground">
          Reconnect the original account to edit dependencies.
        </p>
      )}
      {editing && editable && (
        <div className="space-y-2 rounded-xl bg-[var(--surface-subtle)] p-3">
          {stale ? (
            <div role="alert">
              Dependencies changed.{' '}
              <Button variant="outline" onClick={begin}>
                Reload
              </Button>
            </div>
          ) : (
            <>
              <DependencyPicker
                items={options}
                ids={editing.ids}
                disabled={saving || disabled}
                choose={(ids) => edit({ ...editing, ids })}
              />
              {task.work && <p>The current report will move to Previous runs.</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" disabled={saving} onClick={() => edit(undefined)}>
                  Cancel
                </Button>
                <Button
                  disabled={
                    saving ||
                    disabled ||
                    !changed ||
                    editing.ids.some((id) => !options.some((item) => item.id === id))
                  }
                  onClick={() => void update()}
                >
                  Save dependencies
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
