import { randomUUID } from 'node:crypto'
import type {
  BoardComment,
  ChatContext,
  Discussion,
  DiscussionCommand,
  DiscussionRun,
} from '@piteser/core'
import type { Models } from './index.ts'
import { checkSupport } from './files.ts'
import { AgentError, type Store } from './store.ts'

type Active = { id: string; controller: AbortController }

// A reply invitation shares only the chosen comment's files. The rest of
// the thread remains text-only, including any earlier attached documents.
function selectedFiles(post: Discussion, parentId?: string) {
  return parentId
    ? post.comments.find((item) => item.id === parentId)?.attachments
    : post.attachments
}

// Check the whole planned branch before making the first model call.
function checkBranch(post: Discussion, id: string | undefined, additional: number) {
  if (!id) return
  const byId = new Map(post.comments.map((comment) => [comment.id, comment]))
  let depth = additional
  let cursor: string | undefined = id
  while (cursor) {
    const comment = byId.get(cursor)
    if (!comment) throw new AgentError('Comment not found.', 404)
    if (++depth > 64)
      throw new AgentError('This branch is too deep. Reply to the post or an earlier comment.', 422)
    cursor = comment.parentId
  }
}

function append(post: Discussion, comment: BoardComment): Discussion {
  return {
    ...post,
    updatedAt: comment.createdAt,
    comments: [...post.comments, comment],
    commentCount: post.comments.length + 1,
  }
}

// A participant gets only this post, its chosen parent, the exchange so far
// and recent comments. Keep the selected parent even on a busy discussion.
function context(
  post: Discussion,
  run: DiscussionRun,
  index: number,
  parentId?: string,
): ChatContext {
  const { name, role, provider, model } = run.participants[index % run.participants.length]!
  const comments = post.comments.flatMap((item, i) => {
    const related = item.runId === run.id || item.id === run.parentId
    if (!related && i < post.comments.length - 16) return []
    return [
      {
        id: item.id,
        parentId: item.parentId,
        author: item.author?.name ?? 'Owner',
        body: related ? item.body : item.body.slice(0, 1200),
      },
    ]
  })
  return {
    threadId: 'discussion:' + run.id,
    runId: run.id + ':' + index,
    discussion: { name, role },
    selection: { provider, model },
    history: [],
    tasks: [],
    memories: [],
    prompt: JSON.stringify({
      post: { id: post.id, author: 'Owner', title: post.title, body: post.body },
      comments,
      replyTo: parentId ?? 'post',
    }),
  }
}

export class DiscussionBoard {
  private readonly store: Store
  private readonly models: Models
  private readonly shutdown: AbortSignal
  private readonly active = new Map<string, Active>()
  private readonly pending = new Set<Promise<void>>()
  private readonly detach: () => void

  constructor(store: Store, models: Models, shutdown: AbortSignal) {
    this.store = store
    this.models = models
    this.shutdown = shutdown
    for (const summary of store.discussions()) {
      if (!summary.running) continue
      const post = store.read('discussion', summary.id)!
      if (!post.run) continue
      this.end(
        post,
        post.run,
        post.run.status === 'stopping'
          ? undefined
          : 'Interrupted by restart. Start a new discussion round.',
      )
    }
    this.detach = store.subscribe(({ type, id, runId, nextTurn }) => {
      if (type !== 'discussion.started' && type !== 'discussion.reply_posted') return
      if (!runId || nextTurn === undefined || shutdown.aborted) return
      // Let every subscriber observe the committed reply before we claim the
      // next turn. A provider completion never calls another provider directly.
      const job = Promise.resolve().then(() => this.claim(id, runId, nextTurn))
      this.pending.add(job)
      void job.then(
        () => this.pending.delete(job),
        () => {
          this.pending.delete(job)
          console.error('Could not persist a discussion turn.')
        },
      )
    })
  }

  get running() {
    return this.active.size
  }

  dispatch(key: string, cmd: DiscussionCommand, runningChats: number, session?: string) {
    const post = this.store.read('discussion', cmd.id)
    const now = Date.now()
    if (cmd.type === 'discussion.create') {
      if (post) throw new AgentError('That discussion already exists.', 409)
      const files = this.store.files.prepare(cmd.attachmentIds, session)
      this.store.commit(key, {
        type: 'discussion.created',
        files,
        discussion: {
          id: cmd.id,
          title: cmd.title,
          body: cmd.body,
          ...(files ? { attachments: files.attachments } : {}),
          preview: (cmd.body || files?.attachments[0]?.name || '')
            .replace(/\s+/g, ' ')
            .slice(0, 180)
            .toWellFormed(),
          createdAt: now,
          updatedAt: now,
          vote: 0,
          commentCount: 0,
          comments: [],
          running: false,
        },
      })
      return 'Discussion posted.'
    }
    if (!post) throw new AgentError('Discussion not found.', 404)

    switch (cmd.type) {
      case 'discussion.comment': {
        checkBranch(post, cmd.parentId, 1)
        const files = this.store.files.prepare(cmd.attachmentIds, session)
        const comment: BoardComment = {
          id: randomUUID(),
          body: cmd.body,
          ...(files ? { attachments: files.attachments } : {}),
          parentId: cmd.parentId,
          vote: 0,
          createdAt: now,
        }
        this.store.commit(key, {
          type: 'discussion.commented',
          discussion: append(post, comment),
          files,
        })
        return 'Comment posted.'
      }
      case 'discussion.vote': {
        checkBranch(post, cmd.commentId, 0)
        const discussion = cmd.commentId
          ? {
              ...post,
              comments: post.comments.map((c) =>
                c.id === cmd.commentId ? { ...c, vote: cmd.value } : c,
              ),
            }
          : { ...post, vote: cmd.value }
        this.store.commit(key, { type: 'discussion.voted', discussion })
        return 'Vote updated.'
      }
      case 'discussion.delete':
        if (post.running) throw new AgentError('Stop the discussion before deleting it.', 409)
        this.store.commit(key, { type: 'discussion.deleted', id: post.id })
        return 'Discussion deleted.'
      case 'discussion.start': {
        if (post.running || this.active.has(post.id))
          throw new AgentError('This discussion is already running.', 409)
        const rounds = cmd.rounds ?? 1
        const total = Math.min(6, rounds * cmd.participants.length)
        checkBranch(post, cmd.parentId, total)
        if (this.running + runningChats >= 4)
          throw new AgentError('Too many simultaneous runs.', 429)
        const providers = this.models.providers()
        const files = selectedFiles(post, cmd.parentId)
        if (files && !session) throw new AgentError('Use your paired app to share files.', 403)
        for (const person of cmd.participants) {
          const selected = providers.find((p) => p.id === person.provider)
          if (!selected?.available || !selected.models.includes(person.model))
            throw new AgentError('Choose an available model for each participant.', 422)
          checkSupport(selected, person.model, files)
        }
        const run: DiscussionRun = {
          id: randomUUID(),
          status: 'running',
          participants: cmd.participants,
          parentId: cmd.parentId,
          rounds,
          completed: 0,
          nextTurn: 0,
          total,
        }
        this.active.set(post.id, { id: run.id, controller: new AbortController() })
        try {
          this.store.commit(key, {
            type: 'discussion.started',
            discussion: { ...post, run, running: true, updatedAt: now },
          })
        } catch (error) {
          this.active.delete(post.id)
          throw error
        }
        return 'Discussion started.'
      }
      case 'discussion.stop': {
        const active = this.active.get(post.id)
        const run = post.run
        if (!active || run?.status !== 'running' || run.id !== active.id)
          throw new AgentError('This discussion has already stopped.', 409)
        this.store.commit(key, {
          type: 'discussion.stop_requested',
          discussion: { ...post, run: { ...run, status: 'stopping' } },
        })
        active.controller.abort()
        return 'Discussion stopping.'
      }
    }
  }

  private async claim(id: string, runId: string, index: number) {
    const active = this.active.get(id)
    if (active?.id !== runId) return
    const post = this.store.read('discussion', id)
    const run = post?.run
    if (
      !post ||
      !run ||
      run.id !== runId ||
      run.nextTurn !== index ||
      run.completed !== index ||
      index >= run.total
    )
      return
    const receipt = 'discussion:' + runId + ':' + index
    if (this.store.has(receipt)) return
    if (run.status === 'stopping' || this.shutdown.aborted) return this.end(post, run)
    if (run.status !== 'running') return
    const signal = AbortSignal.any([
      active.controller.signal,
      this.shutdown,
      AbortSignal.timeout(120000),
    ])
    try {
      // Advancing the durable cursor and recording the turn receipt are atomic.
      this.store.commit(receipt, {
        type: 'discussion.turn_claimed',
        discussion: { ...post, run: { ...run, nextTurn: index + 1 } },
      })
      signal.throwIfAborted()
      const parentId = post.comments.findLast((c) => c.runId === runId)?.id ?? run.parentId
      let body = ''
      const input = context(post, run, index, parentId)
      const files = selectedFiles(post, run.parentId)
      if (files) input.attachments = this.store.files.forModel(files, 'discussion', id)
      for await (const delta of this.models.generate(input, signal)) {
        signal.throwIfAborted()
        body += delta
        if (body.length > 8000) throw new Error('Comment too long')
      }
      signal.throwIfAborted()
      if (!body.trim()) throw new Error('Empty comment')
      // Owner votes and comments can arrive while the model is generating.
      const latest = this.store.read('discussion', id)
      if (
        !latest ||
        latest.run?.id !== runId ||
        latest.run.status !== 'running' ||
        latest.run.completed !== index ||
        latest.run.nextTurn !== index + 1
      )
        return
      const updated = append(latest, {
        id: randomUUID(),
        parentId,
        body: body.trim(),
        author: run.participants[index % run.participants.length]!,
        createdAt: Date.now(),
        vote: 0,
        runId,
      })
      const done = index + 1 === run.total
      const discussion: Discussion = {
        ...updated,
        running: !done,
        run: { ...latest.run, completed: index + 1, status: done ? 'completed' : 'running' },
      }
      const reply = { type: 'discussion.reply_posted' as const, discussion }
      if (done) {
        this.store.commit(null, reply, { type: 'discussion.completed', discussion })
        this.active.delete(id)
      } else this.store.commit(null, reply)
    } catch {
      const latest = this.store.read('discussion', id)
      if (!latest || latest.run?.id !== runId || !latest.running) return
      const stopped = active.controller.signal.aborted || this.shutdown.aborted
      this.end(
        latest,
        latest.run,
        stopped
          ? undefined
          : signal.aborted
            ? 'The participant timed out.'
            : 'The participant could not reply. Check the model and start another round.',
      )
    }
  }

  private end(post: Discussion, run: DiscussionRun, error?: string) {
    const discussion: Discussion = {
      ...post,
      updatedAt: Date.now(),
      running: false,
      run: { ...run, status: error ? 'failed' : 'cancelled', error },
    }
    this.store.commit(null, {
      type: error ? 'discussion.failed' : 'discussion.cancelled',
      discussion,
    })
    this.active.delete(post.id)
  }

  async close() {
    this.detach()
    await Promise.allSettled(this.pending)
    for (const [id, active] of this.active) {
      const post = this.store.read('discussion', id)
      if (post?.run?.id === active.id && post.running) this.end(post, post.run)
    }
  }
}
