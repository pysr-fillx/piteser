import { useMemo, useState } from 'react'
import {
  currentPatch,
  patchFiles,
  sameAnchor,
  specialistProject,
  type BoardComment,
  type Discussion,
  type PatchAnchor,
  type PatchFeedback,
  type PatchNote,
  type ProjectKey,
} from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { checkLabel } from './board-evidence.tsx'
import type { Dispatch } from './tools.tsx'

type Check = NonNullable<BoardComment['patchCheck']>
export type PatchDraft = {
  feedback: PatchFeedback
  title: string
  body: string
  specialistIds: string[]
  project: ProjectKey | undefined
}
export type PatchReviewActions = {
  post: Discussion
  comment: BoardComment
  dispatch: Dispatch
  stage: (draft: PatchDraft) => void
}

function label(anchor: PatchAnchor) {
  return (
    (anchor.side === 'after' ? 'added' : 'removed') + ' line ' + anchor.line + ' in ' + anchor.path
  )
}
function NotePanel({
  actions,
  anchor,
  clear,
  current,
}: {
  actions: PatchReviewActions
  anchor: PatchAnchor | undefined
  clear: () => void
  current: boolean
}) {
  const { post, comment, dispatch, stage } = actions
  const [text, write] = useState('')
  const [busy, pending] = useState(false)
  const [confirm, remove] = useState('')
  if (!comment.runId) return null
  const version = { patchId: comment.id, runId: comment.runId }
  const notes = comment.patchNotes ?? []
  async function add() {
    if (!anchor || !current || busy || !text.trim()) return
    pending(true)
    if (
      await dispatch({ type: 'discussion.patch_note', id: post.id, ...version, ...anchor, text })
    ) {
      write('')
      clear()
    }
    pending(false)
  }
  async function erase(noteId: string) {
    pending(true)
    if (await dispatch({ type: 'discussion.patch_note_remove', id: post.id, ...version, noteId }))
      remove('')
    pending(false)
  }
  function draft(note: PatchNote) {
    const origin = comment.patchSource
    if (!current || !origin) return
    stage({
      feedback: { postId: post.id, ...version, noteId: note.id },
      title: ('Review patch feedback · ' + post.title).slice(0, 200).toWellFormed(),
      body: [
        'Review this feedback on the private draft from ' + origin.repo + '@' + origin.sha + '.',
        'Draft ' + version.patchId + ' · ' + label(note),
        note.text,
      ].join('\n\n'),
      specialistIds: [origin.engineer],
      project: post.project ?? specialistProject(origin.engineer),
    })
  }
  return (
    <section aria-label="Private line comments" className="space-y-2 pt-1 text-xs">
      {!current && (
        <div className="font-medium text-[var(--warning)]">
          Outdated draft. Comments stay with this version.
        </div>
      )}
      {current && anchor && (
        <div className="space-y-2 rounded-xl border bg-[var(--surface)] p-3">
          <label className="block break-all font-medium">
            Comment on {label(anchor)}
            <textarea
              className="field mt-2 resize-y py-2 text-base font-normal"
              rows={3}
              maxLength={1000}
              value={text}
              autoFocus
              aria-label="Private line comment"
              disabled={busy}
              onChange={(event) => write(event.target.value)}
            />
          </label>
          <div className="text-muted-foreground">
            Saved only here. Agents won’t receive this comment unless you include it in a new brief.
          </div>
          <div className="flex flex-wrap justify-end gap-1">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                write('')
                clear()
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={busy || !text.trim() || notes.length >= 100}
              onClick={() => void add()}
            >
              Save privately
            </Button>
          </div>
        </div>
      )}
      {notes.map((note) => (
        <div key={note.id} className="rounded-xl border bg-[var(--surface)] px-3 pt-2">
          <div className="break-all font-medium text-muted-foreground">
            {current ? 'Private' : 'Outdated'} · {label(note)}
          </div>
          <div className="mt-1 text-sm whitespace-pre-wrap wrap-anywhere">{note.text}</div>
          <div className="flex flex-wrap items-center gap-1">
            {current && comment.patchSource && (
              <Button
                variant="ghost"
                className="min-h-11 px-1 text-[var(--brand)]"
                disabled={busy || post.running}
                onClick={() => draft(note)}
              >
                Draft follow-up
              </Button>
            )}
            {confirm === note.id ? (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => remove('')}>
                  Keep
                </Button>
                <Button variant="destructive" disabled={busy} onClick={() => void erase(note.id)}>
                  Delete comment
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                className="ml-auto min-h-11 px-1 text-muted-foreground"
                disabled={busy}
                onClick={() => remove(note.id)}
              >
                Remove
              </Button>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

export function PatchReview({
  patch,
  check,
  actions,
}: {
  patch: string
  check: Check | undefined
  actions?: PatchReviewActions | undefined
}) {
  const changes = useMemo(() => patchFiles(patch), [patch])
  const [anchor, choose] = useState<PatchAnchor>()
  const current = !!actions && currentPatch(actions.post, actions.comment)
  const [file, select] = useState('')
  const shown = file ? changes.filter((change) => change.path === file) : changes
  return (
    <section aria-label="Draft verification" className="space-y-2 text-xs">
      <div className="rounded-xl border bg-[var(--surface-subtle)] p-3">
        {check ? (
          <>
            <div className="break-all font-semibold">
              {check.repo} · <span title={check.sha}>{check.sha.slice(0, 10)}</span>
            </div>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums">
              <dt>Baseline</dt>
              <dd>{checkLabel(check.baseline)}</dd>
              <dt>Draft {check.attempt}</dt>
              <dd
                className={
                  check.draft.status === 'passed' && !check.reduced
                    ? 'text-[var(--positive)]'
                    : 'text-[var(--warning)]'
                }
              >
                {checkLabel(check.draft)}
              </dd>
            </dl>
            {check.reduced && (
              <div className="mt-1 text-[var(--warning)]">
                Fewer tests ran on the draft. Review coverage.
              </div>
            )}
          </>
        ) : (
          'Verification details unavailable for this draft.'
        )}
        <div className="mt-2 text-muted-foreground">
          Review only. Nothing was applied or published.
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {changes.length > 1 ? (
          <select
            className="min-h-11 w-full rounded-lg border bg-background px-2"
            aria-label="Changed file"
            disabled={!!anchor}
            value={file}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">All {changes.length} files</option>
            {changes.map((item) => (
              <option key={item.path} value={item.path}>
                {item.path}
              </option>
            ))}
          </select>
        ) : (
          <span className="break-all font-medium">{changes[0]?.path}</span>
        )}
        <span className="flex gap-2 font-medium tabular-nums">
          <span className="text-[var(--positive)]">
            +{shown.reduce((count, item) => count + item.additions, 0)}
          </span>
          <span className="text-destructive">
            −{shown.reduce((count, item) => count + item.deletions, 0)}
          </span>
        </span>
      </div>
      {current && (
        <div className="text-muted-foreground">
          Select an added or removed line to leave a private comment.
        </div>
      )}
      <pre className="max-h-80 overflow-auto text-xs" aria-label="Private patch">
        {shown.map(({ lines, path }) =>
          lines.map(({ line, anchor: item }, index) => {
            const cls = cn(
              'block min-w-full w-fit text-left whitespace-pre',
              item?.side === 'after' && 'bg-emerald-500/15',
              item?.side === 'before' && 'bg-rose-500/15',
            )
            return item && current ? (
              <button
                type="button"
                className={cn(
                  cls,
                  'min-h-9 cursor-pointer hover:underline aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-[var(--brand)]',
                )}
                key={path + ':' + index}
                aria-label={'Comment on ' + label(item)}
                aria-pressed={!!anchor && sameAnchor(item, anchor)}
                disabled={!!anchor && !sameAnchor(item, anchor)}
                onClick={() => choose(item)}
              >
                {line}
              </button>
            ) : (
              <span key={path + ':' + index} className={cls}>
                {line}
              </span>
            )
          }),
        )}
      </pre>
      {actions && (
        <NotePanel
          actions={actions}
          current={current}
          anchor={anchor}
          clear={() => choose(undefined)}
        />
      )}
    </section>
  )
}
