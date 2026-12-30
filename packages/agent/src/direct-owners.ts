import type { DatabaseSync } from 'node:sqlite'
import type { DomainEvent } from './store.ts'
import type { DirectSource } from './task-commands.ts'

type Kind = 'thread' | 'task' | 'approval' | 'memory'
type Accounts = Record<DirectSource['source'], string | undefined>

// Ownership has a different lifetime from navigation. A user can delete a
// conversation while retaining an approved task or an explicitly saved note.
// Keep only the verified provider and account hash on the surviving object.
export function prepareDirectOwners(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS direct_owners (
      kind TEXT NOT NULL CHECK(kind IN ('thread','task','approval','memory')),
      target TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('slack','telegram')),
      account_key TEXT NOT NULL CHECK(length(account_key)=64 AND account_key NOT GLOB '*[^a-f0-9]*'),
      PRIMARY KEY(kind,target)
    ) STRICT;
  `)
}

// Do not infer the owner of an unverified legacy record from the first
// adapter to connect. The single-owner local app retains its offline history.
// Automatic triggers also exclude verified records until their account binds.
export function hiddenOwners(
  db: DatabaseSync,
  kind: Kind,
  accounts: Accounts,
  requireBinding = false,
) {
  const hidden = new Set<string>()
  if (!requireBinding && !accounts.slack && !accounts.telegram) return hidden
  const rows = db
    .prepare(`
    SELECT target FROM direct_owners
    WHERE kind=? AND account_key ${requireBinding ? 'IS NOT' : '!='}
      CASE source WHEN 'slack' THEN ? WHEN 'telegram' THEN ? END
  `)
    .iterate(kind, accounts.slack ?? null, accounts.telegram ?? null)
  for (const row of rows) hidden.add(String(row.target))
  return hidden
}

export function projectDirectOwner(db: DatabaseSync, fact: DomainEvent) {
  function bind(kind: Kind, id: string, source: string, key: string) {
    // Replayed messages can establish an association only once.
    db.prepare(`
      INSERT INTO direct_owners VALUES(?,?,?,?) ON CONFLICT(kind,target) DO NOTHING
    `).run(kind, id, source, key)
    if (
      !db
        .prepare(`SELECT 1 FROM direct_owners
      WHERE kind=? AND target=? AND source=? AND account_key=?`)
        .get(kind, id, source, key)
    )
      throw new Error('Conversation account changed.')
  }
  function inherit(kind: Kind, id: string, from: 'thread' | 'approval', parent?: string) {
    if (!parent) return
    const owner = db
      .prepare('SELECT source,account_key FROM direct_owners WHERE kind=? AND target=?')
      .get(from, parent)
    if (owner) bind(kind, id, String(owner.source), String(owner.account_key))
  }
  switch (fact.type) {
    case 'run.started':
      if (fact.accountKey !== undefined)
        bind('thread', fact.thread.id, fact.thread.source, fact.accountKey)
      break
    case 'approval.requested':
      if (fact.direct)
        bind('approval', fact.approval.id, fact.direct.source, fact.direct.accountKey)
      else if (fact.replacementOf)
        inherit('approval', fact.approval.id, 'approval', fact.replacementOf)
      else inherit('approval', fact.approval.id, 'thread', fact.approval.threadId)
      break
    case 'task.created':
      inherit('task', fact.task.id, 'thread', fact.fromThread)
      break
    case 'memory.updated':
      // A confirmed edit can detach the learned text from the conversation.
      // Preserve an established scope, or take the proposing chat's scope.
      if (
        !db
          .prepare("SELECT 1 FROM direct_owners WHERE kind='memory' AND target=?")
          .get(fact.memory.id)
      )
        inherit(
          'memory',
          fact.memory.id,
          'thread',
          fact.fromThread ?? fact.memory.learned?.threadId,
        )
      break
    case 'memory.saved':
      if (fact.direct) bind('memory', fact.memory.id, fact.direct.source, fact.direct.accountKey)
      else
        inherit(
          'memory',
          fact.memory.id,
          'thread',
          fact.fromThread ?? fact.memory.learned?.threadId,
        )
      break
    case 'approval.deleted':
    case 'task.deleted':
    case 'thread.deleted':
    case 'memory.forgotten':
      db.prepare('DELETE FROM direct_owners WHERE kind=? AND target=?').run(
        fact.type.split('.')[0]!,
        fact.id,
      )
      break
  }
}
