import { randomUUID } from 'node:crypto'
import type { Command, Memory, MemoryConflict, Source } from '@piteser/core'
import { learnFromPrompt, normalizeMemory, preferenceKey } from './learn.ts'
import { historyPreview, importHistory } from './memory-history.ts'
import { MemoryIndex } from './recall.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'
import type { DirectSource } from './task-commands.ts'

type MemoryCommand = Extract<Command, { type: `memory.${string}` }>
type Save = Extract<DomainEvent, { memory: Memory }>
type Conflict = Extract<DomainEvent, { type: 'memory.conflict_detected' }>

// Compare only exact, unqualified slots already recognized by the learner.
// Different formulations of the same answer style or definition are harmless.
function meaning(key: string, raw: string) {
  const text = normalizeMemory(raw)
  if (key === 'preference:response-length') return /detailed|ละเอียด/u.test(text) ? 'long' : 'short'
  if (key === 'preference:language') return /thai|ไทย/u.test(text) ? 'th' : 'en'
  return text.replace(/^.*?(?:\bmeans? |หมายถึง *)/u, '').replace(/^(?:an?|the) /u, '')
}

function proposed(prompt: string) {
  const [fact] = learnFromPrompt(prompt)
  const text = fact?.text ?? prompt
  return { text, key: fact?.key ?? preferenceKey(text), automatic: !!fact }
}

export class PersonalMemory {
  private readonly store: Store
  private index: MemoryIndex
  private excluded: ReadonlySet<string> = new Set()
  private readonly hiddenThreads: () => ReadonlySet<string>
  private readonly hiddenMemories: () => ReadonlySet<string>
  private generation = 0
  private enabled: boolean

  constructor(
    store: Store,
    hiddenThreads: () => ReadonlySet<string>,
    hiddenMemories: () => ReadonlySet<string>,
  ) {
    this.store = store
    this.hiddenThreads = hiddenThreads
    this.hiddenMemories = hiddenMemories
    this.index = new MemoryIndex(store.list('memory'))
    this.enabled = store.read('memorySettings', 'automatic')?.enabled ?? true
    // Approvals and manual changes reach the same index, only after commit.
    store.subscribe(({ type, id }) => {
      if (type === 'memory.automatic_changed') {
        this.enabled = store.read('memorySettings', 'automatic')!.enabled
        this.generation++
      } else if (type === 'memory.conflict_resolved') {
        this.generation++
      } else if (type === 'memory.forgotten') {
        // An older, slower reply must not bring a forgotten note back.
        this.generation++
        this.index.remove(id)
      } else if (
        type === 'memory.saved' ||
        type === 'memory.imported' ||
        type === 'memory.updated'
      ) {
        const memory = store.read('memory', id)
        if (type === 'memory.updated' && !memory?.learned) this.generation++
        if (memory && !this.excluded.has(id)) this.index.upsert(memory)
      }
    })
  }

  get automatic() {
    return this.enabled
  }

  // An adapter rebind need not write an event. Scope the index before ranking,
  // checking duplicates or comparing definitions, including for offline review.
  private visibleIndex() {
    const hidden = this.hiddenMemories()
    if (hidden.size !== this.excluded.size || [...hidden].some((id) => !this.excluded.has(id))) {
      this.index = new MemoryIndex(this.store.list('memory').filter((item) => !hidden.has(item.id)))
      this.excluded = hidden
    }
    return this.index
  }

  preview() {
    return historyPreview(this.store, this.visibleIndex(), this.enabled)
  }

  private review(
    ref: Conflict['conflict'],
    hidden = this.hiddenThreads(),
    index = this.visibleIndex(),
  ): MemoryConflict | undefined {
    const { id, revision, source, threadId, turnId } = ref
    if (hidden.has(threadId)) return
    const thread = this.store.read('thread', threadId)
    if (
      !thread ||
      thread.project ||
      thread.source !== source ||
      (thread.botId ?? 'piteser') !== 'piteser'
    )
      return
    const turn = thread.turns.find((turn) => turn.id === turnId)
    if (!turn || turn.status !== 'completed' || turn.approvalId || turn.attachments) return
    const { key, text } = proposed(turn.prompt)
    if (!key || index.definition(key)?.id !== id || index.hasText(text)) return
    return { id, revision, source, proposed: text, createdAt: turn.createdAt }
  }

  conflicts(hidden = this.hiddenThreads()) {
    const index = this.visibleIndex()
    return this.store.list('memoryConflict').flatMap((ref) => this.review(ref, hidden, index) ?? [])
  }

  recall(prompt: string, history: readonly { prompt: string }[]) {
    return this.visibleIndex()
      .select(
        prompt,
        history.map((turn) => turn.prompt),
      )
      .map((m) => m.text)
  }

  dispatch(key: string, cmd: MemoryCommand, direct?: DirectSource) {
    switch (cmd.type) {
      case 'memory.resolve': {
        const ref = this.store.read('memoryConflict', cmd.id)
        const review = ref && ref.revision === cmd.revision && this.review(ref)
        if (!review) throw new AgentError('Memory changed. Review it again.', 409)
        // Accepting is an explicit owner edit. The replacement stays if the
        // source conversation is deleted, just like a hand-written correction.
        const facts: DomainEvent[] = [{ type: 'memory.conflict_resolved', id: cmd.id }]
        if (cmd.choice === 'replace')
          facts.unshift({
            type: 'memory.updated',
            fromThread: ref.threadId,
            memory: { id: cmd.id, createdAt: Date.now(), text: review.proposed },
          })
        this.store.commit(key, ...facts)
        return cmd.choice === 'keep' ? 'Saved memory kept.' : 'Memory updated.'
      }
      case 'memory.skip':
      case 'memory.import':
        return importHistory(this.store, this.visibleIndex(), this.enabled, key, cmd)
      case 'memory.automatic':
        this.store.commit(key, {
          type: 'memory.automatic_changed',
          settings: { id: 'automatic', enabled: cmd.enabled },
        })
        return cmd.enabled
          ? 'Automatic memory is on.'
          : 'Learning paused. Saved memories still work.'
      case 'memory.save':
        this.store.commit(key, {
          type: 'memory.saved',
          direct,
          memory: { id: randomUUID(), createdAt: Date.now(), text: cmd.text },
        })
        return 'Saved to memory.'
      case 'memory.update':
      case 'memory.forget': {
        const current = this.store.read('memory', cmd.id)
        if (!current || this.hiddenMemories().has(cmd.id))
          throw new AgentError('Memory not found.', 404)
        if (
          (cmd.expected !== undefined && cmd.expected !== current.text) ||
          (cmd.type === 'memory.forget' &&
            cmd.learnedTurnId !== undefined &&
            cmd.learnedTurnId !== current.learned?.turnId)
        )
          throw new AgentError('Memory changed. Review it again.', 409)
        if (cmd.type === 'memory.forget') {
          this.store.commit(key, { type: 'memory.forgotten', id: cmd.id })
          return 'Memory removed.'
        }
        this.store.commit(key, {
          type: 'memory.updated',
          memory: { id: cmd.id, createdAt: Date.now(), text: cmd.text },
        })
        return 'Memory updated.'
      }
    }
  }

  // Stage only the owner's words. Finish synchronously in the same transaction
  // as a successful reply. A pause during generation invalidates pending saves.
  prepare(prompt: string, source: Source, threadId: string, turnId: string) {
    if (!this.enabled) return
    const generation = this.generation
    const { key, text, automatic } = proposed(prompt)
    const index = this.visibleIndex()
    const previous = key ? index.definition(key) : undefined
    // A future review can apply additional rules to eligible messages that
    // did not match. Never retry duplicate, rejected or interrupted saves.
    if (!automatic && !previous) {
      const eligible = () =>
        generation === this.generation &&
        !this.hiddenThreads().has(threadId) &&
        !(key && this.visibleIndex().definition(key))
      if (eligible()) return { review: eligible }
      return
    }
    if (index.hasText(text)) return
    const startRevision = this.store.revision
    const save = (): Save | Conflict | undefined => {
      if (generation !== this.generation || this.hiddenThreads().has(threadId)) return
      // A correction staged before a rebind cannot target a previously
      // invisible definition that became visible while the model was busy.
      if (index !== this.visibleIndex() || index.hasText(text)) return
      const current = key ? index.definition(key) : undefined
      // Never undo an owner edit or removal, or overwrite a newer correction
      // just because the older model call finished later.
      if (previous && previous.id !== current?.id) return
      if (current && key) {
        if (!previous && !current.learned) return
        if ((current.learned?.startRevision ?? 0) > startRevision) return
        const pending = this.store.read('memoryConflict', current.id)
        if (pending && pending.revision > startRevision) return
        if (meaning(key, current.text) === meaning(key, text)) return
        // Preserve direct corrections to a learned definition. An ambiguous
        // restatement, preference change or owner note always needs review.
        const explicit =
          key.startsWith('definition:') &&
          /^(?:by |when (?:i|we) say |actually\b|correction\b|ขอแก้ไข)/iu.test(prompt.trim())
        if (!current.learned || !explicit)
          return {
            type: 'memory.conflict_detected',
            conflict: { id: current.id, revision: startRevision, source, threadId, turnId },
          }
      }
      if (!automatic) return
      return {
        type: current ? 'memory.updated' : 'memory.saved',
        fromThread: threadId,
        memory: {
          id: current?.id ?? randomUUID(),
          createdAt: Date.now(),
          text,
          learned: { source, threadId, turnId, startRevision, ...(key ? { key } : {}) },
        },
      }
    }
    return { save }
  }
}
