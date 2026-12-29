import { randomUUID } from 'node:crypto'
import {
  currentPatch,
  patchFiles,
  sameAnchor,
  specialistProject,
  type Discussion,
  type DiscussionCommand,
} from '@piteser/core'
import { AgentError, type Store } from './store.ts'

type Edit = Extract<
  DiscussionCommand,
  { type: 'discussion.patch_note' | 'discussion.patch_note_remove' }
>
const stale = () =>
  new AgentError('This draft or comment changed. Open the latest patch and review it again.', 409)

export function editPatchNote(store: Store, key: string, post: Discussion, command: Edit) {
  const target = post.comments.find((item) => item.id === command.patchId)
  if (!target?.patch || target.runId !== command.runId || target.boardRole !== 'specialist')
    throw stale()
  const notes = target.patchNotes ?? []
  let patchNotes
  if (command.type === 'discussion.patch_note_remove') {
    patchNotes = notes.filter((note) => note.id !== command.noteId)
    if (patchNotes.length === notes.length) throw stale()
  } else {
    if (!currentPatch(post, target)) throw stale()
    const match = patchFiles(target.patch).some(
      (file) =>
        file.path === command.path &&
        file.lines.some(({ anchor }) => anchor && sameAnchor(anchor, command)),
    )
    if (!match) throw new AgentError('Select an added or removed line in this patch.', 409)
    if (notes.length >= 100)
      throw new AgentError('Remove a comment before adding another to this patch.', 409)
    const { path, side, line, text } = command
    patchNotes = [...notes, { id: randomUUID(), path, side, line, text, createdAt: Date.now() }]
  }
  // Nested under the private report. Not a Board reply, model turn, unread
  // result or activity preview. No note text is included in the event log.
  const comments = post.comments.map((comment) =>
    comment.id === target.id ? { ...comment, patchNotes } : comment,
  )
  store.commit(key, {
    type:
      command.type === 'discussion.patch_note'
        ? 'discussion.patch_noted'
        : 'discussion.patch_note_removed',
    discussion: { ...post, comments },
  })
  return command.type === 'discussion.patch_note'
    ? 'Private comment saved.'
    : 'Private comment removed.'
}

// The body is the editable brief the owner actually reviewed. Never append
// notes, original source or diff text to the provider input on their behalf.
export function checkPatchFeedback(
  store: Store,
  command: Extract<DiscussionCommand, { type: 'discussion.delegate' }>,
) {
  const ref = command.feedback
  if (!ref) return
  const post = store.read('discussion', ref.postId)
  const report = post?.comments.find((item) => item.id === ref.patchId && item.runId === ref.runId)
  if (
    !post ||
    !report?.patchSource ||
    !currentPatch(post, report) ||
    !report.patchNotes?.some((item) => item.id === ref.noteId) ||
    !command.create ||
    command.create.project !== (post.project ?? specialistProject(report.patchSource.engineer))
  )
    throw stale()
}
