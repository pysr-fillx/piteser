import type { ReleaseCopy } from '@piteser/core/releases'
import type { WritingModels } from '../../apps/bot/src/announcements/host.ts'

export const text = 'CashMine now keeps your place when you return to the dashboard.'

export function models(post = JSON.stringify({ post: text }), verdict = 'PUBLISH') {
  const calls: ReleaseCopy[] = []
  const service: WritingModels = {
    providers: () => [
      { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
    ],
    async *releaseCopy(_selection, ctx) {
      calls.push(ctx)
      yield ctx.post ? verdict : post
    },
  }
  return { service, calls }
}
