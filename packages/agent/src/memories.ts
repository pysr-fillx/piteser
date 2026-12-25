import { randomUUID } from 'node:crypto'
import type { Command, Memory, Source } from '@piteser/core'
import { learnFromPrompt, preferenceKey } from './learn.ts'
import { historyPreview, importHistory } from './memory-history.ts'
import { MemoryIndex } from './recall.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'

type MemoryCommand = Extract<Command, { type: `memory.${string}` }>
type Save = Extract<DomainEvent, { memory: Memory }>

export class PersonalMemory {
  private readonly store: Store
  private readonly index: MemoryIndex
  private generation = 0
  private enabled: boolean

  constructor(store: Store) {
    this.store = store
    this.index = new MemoryIndex(store.list('memory'))
    this.enabled = store.read('memorySettings', 'automatic')?.enabled ?? true
    // Approvals and manual changes reach the same index, only after commit.
    store.subscribe(({ type, id }) => {
      if (type === 'memory.automatic_changed') {
        this.enabled = store.read('memorySettings', 'automatic')!.enabled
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
        if (memory) this.index.upsert(memory)
      }
    })
  }

  get automatic() {
    return this.enabled
  }

  preview() {
    return historyPreview(this.store, this.index, this.enabled)
  }

  recall(prompt: string, history: readonly { prompt: string }[]) {
    return this.index
      .select(
        prompt,
        history.map((turn) => turn.prompt),
      )
      .map((m) => m.text)
  }

  dispatch(key: string, cmd: MemoryCommand) {
    switch (cmd.type) {
      case 'memory.skip':
      case 'memory.import':
        return importHistory(this.store, this.index, this.enabled, key, cmd)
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
          memory: { id: randomUUID(), createdAt: Date.now(), text: cmd.text },
        })
        return 'Saved to memory.'
      case 'memory.update':
      case 'memory.forget': {
        const current = this.store.read('memory', cmd.id)
        if (!current) throw new AgentError('Memory not found.', 404)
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
    const [candidate] = learnFromPrompt(prompt)
    // A future review can apply additional rules to eligible messages that
    // did not match. Never retry duplicate, rejected or interrupted saves.
    if (!candidate) {
      const key = preferenceKey(prompt)
      const eligible = () => generation === this.generation && !(key && this.index.definition(key))
      if (eligible()) return { review: eligible }
      return
    }
    if (this.index.hasText(candidate.text)) return
    const { text } = candidate
    const key = candidate.key ?? preferenceKey(text)
    const previous = key ? this.index.definition(key) : undefined
    if (previous && !previous.learned) return
    const startRevision = this.store.revision
    const save = (): Save | undefined => {
      if (generation !== this.generation || this.index.hasText(text)) return
      const current = key ? this.index.definition(key) : undefined
      // Never undo an owner edit or removal, or overwrite a newer correction
      // just because the older model call finished later.
      if (previous && previous.id !== current?.id) return
      if (current && (!current.learned || current.learned.startRevision > startRevision)) return
      return {
        type: current ? 'memory.updated' : 'memory.saved',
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
