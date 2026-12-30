import { createHash } from 'node:crypto'
import { bot, id } from '@piteser/core'
import { z } from 'zod'
import { hiddenOwners } from './direct-owners.ts'
import type { DatabaseSync } from 'node:sqlite'

// Only the authenticated adapter supplies this context. No raw account,
// conversation, recipient address or provider envelope belongs in Tasks.
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const directSource = z.strictObject({
  source: z.enum(['slack', 'telegram']),
  accountKey: hash,
  threadId: hash,
})
export type DirectSource = z.infer<typeof directSource>
export function accountKey(serializedAccount: string) {
  return createHash('sha256').update(serializedAccount).digest('hex')
}

// The immutable task title supplies the admitted text. Keep the resolved
// recipient at creation, even after a rename, reassignment or history trim.
export const taskCommand = directSource.extend({
  id,
  requestId: hash,
  recipient: bot.pick({ id: true, name: true }).strict().optional(),
})
export type TaskCommand = z.infer<typeof taskCommand>
export type CommandReceipt = Omit<TaskCommand, 'id' | 'recipient'>

export function commandIntake({ threadId, requestId }: CommandReceipt) {
  return { kind: 'command' as const, id: threadId, entry: requestId }
}

// Only join the task that received this command. Project the title once,
// without loading any reports, assigned model configuration or chat history.
export function commandSources(
  db: DatabaseSync,
  accounts: Record<DirectSource['source'], string | undefined>,
  threads: ReadonlySet<string>,
  requireBinding = false,
) {
  const hidden = hiddenOwners(db, 'task', accounts, requireBinding)
  // A private turn can also hand work to a specialist via an approval.
  // Its approval still identifies the thread if an ambiguous old run lost
  // its attribution in turn_work. Neither path can authorize the other.
  if (threads.size) {
    const handoffs = db.prepare(`
      WITH hidden(thread) AS (SELECT value FROM json_each(?))
      SELECT owner_id FROM turn_work WHERE owner_kind='task'
        AND thread IN hidden
      UNION ALL
      SELECT data->>'taskId' FROM entities WHERE kind='approval'
        AND data->>'taskId' IS NOT NULL AND data->>'threadId' IN hidden
    `)
    for (const row of handoffs.iterate(JSON.stringify([...threads])))
      hidden.add(String(row.owner_id))
  }
  const byTask = new Map<string, TaskCommand & { title: string; at: number }>()
  const rows = db
    .prepare(`
    SELECT c.id, c.data, t.data->>'title' AS title, e.created, e.command
    FROM entities c JOIN entities t ON t.kind='task' AND t.id=c.id
    LEFT JOIN events e ON e.revision=c.version AND e.type='task.created' AND e.entity=t.id
    WHERE c.kind='taskCommand' ORDER BY c.version
  `)
    .iterate()
  for (const row of rows) {
    const origin = taskCommand.parse(JSON.parse(String(row.data)))
    if (
      hidden.has(origin.id) ||
      origin.id !== row.id ||
      accounts[origin.source] !== origin.accountKey ||
      row.command !== origin.source + ':' + origin.requestId
    ) {
      hidden.add(String(row.id))
      continue
    }
    byTask.set(origin.id, { ...origin, title: String(row.title), at: Number(row.created) })
  }
  return { hidden, byTask }
}
