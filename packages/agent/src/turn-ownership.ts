import type { DatabaseSync } from 'node:sqlite'
import { workflowDiscussionId } from '@piteser/core'
import type { DomainEvent } from './store.ts'

// A chat owns its admitted turns until a specific proposal is handed off.
// Persist references only. The original run receipt establishes the source,
// and action, draft and question IDs are scoped to the turn that proposed them.
export function prepareTurnOwnership(db: DatabaseSync) {
  const prepared = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='turn_work'")
  if (prepared.get()) return
  db.exec('BEGIN IMMEDIATE')
  try {
    // Another process can have completed the upgrade while we waited for the writer.
    if (prepared.get()) {
      db.exec('COMMIT')
      return
    }
    db.exec(`
      CREATE TABLE turn_work (
        revision INTEGER PRIMARY KEY, thread TEXT NOT NULL, entry TEXT NOT NULL,
        source TEXT NOT NULL, created REAL NOT NULL, status TEXT NOT NULL,
        approval TEXT, draft TEXT, question TEXT,
        owner_kind TEXT, owner_id TEXT,
        UNIQUE(thread, entry)
      ) STRICT;
      CREATE INDEX turn_approval ON turn_work(approval) WHERE approval IS NOT NULL;
      CREATE INDEX turn_draft ON turn_work(draft) WHERE draft IS NOT NULL;
      CREATE INDEX turn_question ON turn_work(question) WHERE question IS NOT NULL;
      CREATE INDEX turn_owner ON turn_work(owner_kind,owner_id) WHERE owner_id IS NOT NULL;

      -- Upgrade only retained, uniquely receipted turns. Do not infer a
      -- relationship from a neighbouring message or the most recent run.
      CREATE INDEX IF NOT EXISTS ownership_deletions ON events(type,entity,revision)
        WHERE type IN ('thread.deleted','task.deleted','discussion.deleted');
      INSERT INTO turn_work(revision,thread,entry,source,created,status,approval,draft,question)
      SELECT e.revision,t.id,j.value->>'id',t.data->>'source',j.value->>'createdAt',
        j.value->>'status',j.value->>'approvalId',j.value->>'$.boardDraft.id',j.value->>'questionId'
      FROM entities t, json_each(t.data,'$.turns') j
      JOIN events e ON e.entity=t.id AND e.type='run.started'
        AND e.command=(t.data->>'source') || ':' || (j.value->>'id')
      WHERE t.kind='thread'
        AND NOT EXISTS (SELECT 1 FROM events other
          WHERE other.entity=t.id AND other.type='run.started' AND other.revision!=e.revision
            AND other.command IN ('web:' || (j.value->>'id'), 'slack:' || (j.value->>'id'),
              'telegram:' || (j.value->>'id')))
        AND NOT EXISTS (SELECT 1 FROM events d WHERE d.entity=t.id
          AND d.type='thread.deleted' AND d.revision>e.revision)
      GROUP BY e.revision HAVING count(*)=1;

      -- A deleted post cannot reclaim a turn if its native ID is reused.
      UPDATE turn_work SET draft=NULL,question=NULL
      WHERE (draft IS NOT NULL OR question IS NOT NULL) AND EXISTS (
        SELECT 1 FROM events d WHERE d.type='discussion.deleted'
          AND d.entity=coalesce(draft,'workflow-' || question) AND d.revision>turn_work.revision
      );
      UPDATE turn_work SET question=NULL
      WHERE question IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM entities q WHERE q.kind='question' AND q.id=question AND q.data->>'threadId'=thread
      ) AND NOT EXISTS (
        SELECT 1 FROM entities p WHERE p.kind='discussion' AND p.id='workflow-' || question
          AND p.data->>'workflowId' IS NOT NULL
      );
      UPDATE turn_work SET owner_kind='discussion',owner_id=p.id
      FROM entities p WHERE p.kind='discussion' AND (
        (draft=p.id AND p.data->>'workflowId' IS NULL AND p.data->>'fromSlack' IS NULL)
        OR ('workflow-' || question=p.id AND p.data->>'workflowId' IS NOT NULL)
      );
      UPDATE turn_work SET approval=NULL
      WHERE approval IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM entities a WHERE a.kind='approval' AND a.id=approval
          AND a.data->>'source'=source AND a.data->>'threadId'=thread
      );
      UPDATE turn_work SET owner_kind='task',owner_id=t.id
      FROM entities a JOIN entities t ON t.kind='task' AND t.id=a.data->>'taskId'
      WHERE a.kind='approval' AND a.id=approval AND a.data->>'source'=source
        AND a.data->>'threadId'=thread AND NOT EXISTS (
          SELECT 1 FROM events d WHERE d.entity=t.id AND d.type='task.deleted'
            AND d.revision>turn_work.revision
        );
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Called in the same transaction as the originating event. The task approval
// and the workflow start may precede creation of their target in that commit.
export function projectTurnOwnership(db: DatabaseSync, fact: DomainEvent, revision: number) {
  switch (fact.type) {
    case 'run.started': {
      const { id, source, turns } = fact.thread
      const turn = turns.at(-1)
      if (!turn) return
      const receipt = db
        .prepare(`
        SELECT count(*) FROM events
        WHERE type='run.started' AND entity=$id
          AND command IN ('web:' || $entry, 'slack:' || $entry, 'telegram:' || $entry)
        HAVING count(*)=1 AND max(revision=$revision AND command=$source || ':' || $entry)
      `)
        .get({ id, source, entry: turn.id, revision })
      if (!receipt) {
        // A conflicting legacy continuation invalidates both attributions.
        db.prepare('DELETE FROM turn_work WHERE thread=? AND entry=?').run(id, turn.id)
        return
      }
      db.prepare(`
        INSERT INTO turn_work(revision,thread,entry,source,created,status)
        VALUES(?,?,?,?,?,?)
      `).run(revision, id, turn.id, source, turn.createdAt, turn.status)
      return
    }
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled': {
      const turn = fact.thread.turns.at(-1)
      if (!turn) return
      db.prepare(`
        UPDATE turn_work SET status=?,approval=?,draft=?,question=? WHERE thread=? AND entry=? AND status='running'
      `).run(
        turn.status,
        turn.approvalId ?? null,
        turn.boardDraft?.id ?? null,
        turn.questionId ?? null,
        fact.thread.id,
        turn.id,
      )
      return
    }
    case 'approval.accepted':
    case 'action.completed': {
      const { id, taskId, threadId, source } = fact.approval
      if (taskId && threadId)
        db.prepare(`
          UPDATE turn_work SET owner_kind='task',owner_id=?
          WHERE approval=? AND thread=? AND source=? AND owner_id IS NULL
        `).run(taskId, id, threadId, source)
      return
    }
    case 'discussion.created':
      if (!fact.discussion.workflowId && !fact.discussion.fromSlack)
        db.prepare(`
          UPDATE turn_work SET owner_kind='discussion',owner_id=draft
          WHERE draft=? AND owner_id IS NULL
        `).run(fact.discussion.id)
      return
    case 'question.started':
      db.prepare(`
        UPDATE turn_work SET owner_kind='discussion',owner_id=?
        WHERE question=? AND owner_id IS NULL
      `).run(workflowDiscussionId(fact.id), fact.id)
      return
    case 'question.withdrawn':
    case 'question.expired':
      db.prepare('UPDATE turn_work SET question=NULL WHERE question=?').run(fact.id)
      return
    case 'approval.deleted':
      db.prepare('UPDATE turn_work SET approval=NULL WHERE approval=?').run(fact.id)
      return
    case 'task.deleted':
    case 'discussion.deleted':
      db.prepare(`
        UPDATE turn_work SET owner_kind=NULL,owner_id=NULL,draft=NULL,question=NULL,approval=NULL
        WHERE owner_kind=? AND owner_id=?
      `).run(fact.type.split('.')[0]!, fact.id)
      return
    case 'thread.deleted':
      db.prepare('DELETE FROM turn_work WHERE thread=?').run(fact.id)
  }
}
