import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defineTool, type Tool } from '@piteser/core/tools'
import { z } from 'zod'
import { excerpt } from './text.ts'

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)
const conversation = z.object({
  source: z.enum(['slack', 'telegram']),
  accountId: id,
  channelId: id,
  threadId: id,
})
export type Conversation = z.infer<typeof conversation>
const empty = z.strictObject({})
const search = z.strictObject({ query: z.string().trim().min(1).max(100) })

export function journalTools(directory: string, scope: Conversation): Tool[] {
  const { source, accountId, channelId, threadId } = conversation.parse(scope)
  const resource = {
    connection: { integration: source, id: accountId },
    id: channelId + '/' + threadId,
  }
  const label = source === 'slack' ? 'Slack' : 'Telegram'
  const base = { resource, permission: source + '.messages.read', effect: 'read' } as const

  // Both tools are bound to the same conversation before the model sees them.
  // Select the newest matching entries, then return them in conversation order.
  function read(query: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const db = new DatabaseSync(join(directory, 'events.sqlite'), { readOnly: true, timeout: 1000 })
    try {
      // Search only text we would show the agent, including after truncation.
      db.function('excerpt', { deterministic: true }, (value) => excerpt(String(value)))
      const rows = db
        .prepare(`
        SELECT seq, message_id, sender_kind, coalesce(occurred_at, received_at) AS at, excerpt(text) AS visible
        FROM events
        WHERE source=? AND account_id=? AND channel_id=? AND thread_id=?
          AND instr(lower(excerpt(text)), lower(?)) > 0
        ORDER BY at DESC, seq DESC LIMIT 11
      `)
        .all(source, accountId, channelId, threadId, query)
      return {
        truncated: rows.length > 10,
        messages: rows
          .slice(0, 10)
          .reverse()
          .map((row) => ({
            seq: row.seq,
            messageId: row.message_id,
            sender: row.sender_kind,
            at: row.at,
            text: row.visible,
          })),
      }
    } finally {
      db.close()
    }
  }

  return [
    defineTool(
      {
        ...base,
        name: source + '_read_thread',
        description: 'Read the last ten captured messages in this ' + label + ' thread.',
        parameters: empty.toJSONSchema(),
      },
      (input) => empty.parse(input),
      async (_, signal) => read('', signal),
    ),
    defineTool(
      {
        ...base,
        name: source + '_search',
        description: 'Find up to ten literal text matches in this captured ' + label + ' thread.',
        parameters: search.toJSONSchema(),
      },
      (input) => search.parse(input),
      async ({ query }, signal) => read(query, signal),
    ),
  ]
}
