import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import {
  discussionCommand,
  discussionResponse,
  type DiscussionResponse,
} from '@piteser/core/discussion'
import { workAgentLeaseMs, type WorkAgentId } from '@piteser/core/participation'
import { EventStore } from '../apps/bot/src/store.ts'
import { getWork, priorCommand } from '../apps/bot/src/work.ts'
import { discussionDue, readDiscussion } from '../apps/bot/src/discussion.ts'
import { MissingReference, WorkConflict } from '../apps/bot/src/requests.ts'

const models = { design: 'designer', qa: 'tester' }
const create = () => ({
  commandId: randomUUID(),
  action: 'create' as const,
  request: 'Private customer request',
  definition: {
    title: 'Improve navigation',
    project: 'Team A',
    owner: 'Private owner',
    objective: 'Keep the current screen on rotation',
    priority: 'normal' as const,
    acceptanceCriteria: ['Verify rotation'],
  },
})
const target = (id = 1, version = 1) => ({ id, version, commandId: randomUUID() })
const note = (text: string, mentions: WorkAgentId[] = [], replyTo: number | null = null) => ({
  action: 'post' as const,
  text,
  mentions,
  replyTo,
  kind: 'note' as const,
})
const silent = { action: 'silent' as const }

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-discussion-'))
  let now = 100
  const open = () => new EventStore(directory, () => now)
  const store = open()
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  t.after(async () => {
    db.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    db,
    store,
    open,
    advance: () => {
      now += workAgentLeaseMs + 1
    },
    detail: (id = 1) => readDiscussion(db, getWork(db, id), models, true),
    decide: (agent: WorkAgentId, action: 'join' | 'watch' | 'pass' = 'join') => {
      const job = store.claimDecision(agent)!
      assert.ok(store.finishDecision(job, { action, reason: 'Assess as ' + agent }))
      return job.id
    },
  }
}

test('offline messages stay in one Work, enforce command identity and never backfill old journals', async (t) => {
  const { db, store, detail } = await fixture(t)
  assert.equal(discussionDue(db), null)
  const created = create()
  store.saveWork(created)
  store.saveWork(create())
  db.exec(
    'DROP TABLE discussion_turns; DROP TABLE discussion_commands; DROP TABLE discussion_messages',
  )
  assert.deepEqual(detail().messages, [])
  assert.equal(store.claimDiscussion(models), undefined)
  assert.equal(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discussion_turns'").get(),
    undefined,
  )

  const post = {
    ...target(),
    ...note(' Waiting for a screenshot ', ['qa']),
    kind: 'blocker' as const,
  }
  for (const extra of [
    { agentId: 'qa' },
    { model: 'forged' },
    { mentions: ['qa', 'qa'] },
    { text: ' ' },
    { text: 'x'.repeat(2001) },
  ])
    assert.equal(discussionCommand.safeParse({ ...post, ...extra }).success, false)
  assert.throws(() => store.saveDiscussion({ ...post, commandId: created.commandId }), WorkConflict)
  assert.throws(() => store.saveDiscussion({ ...post, mentions: ['mobile'] }), WorkConflict)
  assert.equal(store.saveDiscussion(post), 1)
  assert.equal(store.saveDiscussion(post), 1)
  assert.throws(() => store.saveDiscussion({ ...post, text: 'another' }), WorkConflict)
  assert.throws(() => store.saveWork({ ...create(), commandId: post.commandId }), WorkConflict)
  assert.throws(
    () => store.saveDiscussion({ ...target(2), ...note('wrong work', [], 1) }),
    MissingReference,
  )
  assert.throws(
    () => store.saveDiscussion({ ...target(2), action: 'resolve', messageId: 1 }),
    WorkConflict,
  )
  assert.throws(() => store.saveDiscussion({ ...target(), action: 'discuss' }), WorkConflict)
  assert.throws(() => store.saveDiscussion({ ...target(1, 2), ...note('stale') }), WorkConflict)

  store.saveDiscussion({ ...target(), ...note('Screenshot added', [], 1) })
  const resolve = { ...target(), action: 'resolve' as const, messageId: 1 }
  store.saveDiscussion(resolve)
  store.saveDiscussion(resolve)
  assert.equal(detail().messages[0]?.resolvedAt, 100)
  store.saveDiscussion({ ...target(), action: 'reopen', messageId: 1 })
  assert.deepEqual(
    detail().messages.map((m) => [m.agentId, m.text, m.replyTo, m.resolvedAt]),
    [
      [null, 'Waiting for a screenshot', null, null],
      [null, 'Screenshot added', 1, null],
    ],
  )
  assert.equal(getWork(db, 1).version, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM events').get()?.n, 2)
  assert.deepEqual(detail(2).messages, [])
  assert.equal(discussionDue(db), null)
  assert.equal(store.claimDiscussion(models), undefined)

  const run = { ...target(), action: 'start' }
  db.exec(
    'CREATE TABLE work_run_commands (commandId TEXT PRIMARY KEY, workId INTEGER, command TEXT)',
  )
  db.prepare('INSERT INTO work_run_commands VALUES(?,?,?)').run(
    run.commandId,
    1,
    JSON.stringify(run),
  )
  assert.equal(priorCommand(db, run), 1)
  assert.throws(() => store.saveDiscussion({ ...post, commandId: run.commandId }), WorkConflict)
})

test('joined agents see peers only after decisions settle and can reply, stay silent or disagree within a finite round', async (t) => {
  const { db, store, detail, decide } = await fixture(t)
  const roster = { ...models, investigator: 'ci' }
  store.saveWork(create(), roster, true)
  decide('qa')
  decide('design')
  assert.equal(discussionDue(db), null)
  assert.equal(store.claimDiscussion(roster), undefined)
  decide('investigator', 'watch')
  assert.equal(discussionDue(db), 0)
  assert.equal(detail().pending, 2)
  const design = store.claimDiscussion(roster)!
  assert.equal(design.agentId, 'design')
  assert.deepEqual(design.context.joined, ['design', 'qa'])
  assert.deepEqual(design.context.intents, { design: 'Assess as design', qa: 'Assess as qa' })
  assert.doesNotMatch(JSON.stringify(design.context), /Private|investigator|eventId|senderId/)
  assert.equal(store.claimDiscussion(roster), undefined)
  assert.ok(
    store.finishDiscussion(design, {
      ...note('I can map navigation.', ['qa']),
      kind: 'commitment',
    }),
  )
  assert.equal(store.finishDiscussion(design, note('duplicate')), false)
  const qa = store.claimDiscussion(roster)!
  assert.equal(qa.context.triggerId, 1)
  assert.equal(qa.context.messages[0]?.kind, 'commitment')
  assert.ok(
    store.finishDiscussion(qa, {
      ...note('The repro uses a different route.', [], 1),
      kind: 'disagreement',
    }),
  )
  const followup = store.claimDiscussion(roster)!
  assert.equal(followup.agentId, 'design')
  assert.equal(followup.context.triggerId, 2)
  store.finishDiscussion(followup, note('Can you share steps?', ['qa'], 2))
  const last = store.claimDiscussion(roster)!
  assert.equal(last.agentId, 'qa')
  store.finishDiscussion(last, note('Rotate twice.', ['design'], 3))
  assert.equal(store.claimDiscussion(roster), undefined)
  assert.equal(detail().pending, 0)
  assert.deepEqual(
    detail().messages.map((m) => m.agentId),
    ['design', 'qa', 'design', 'qa'],
  )

  const prompt = { ...target(), ...note('Can you try again?', ['qa']) }
  store.saveDiscussion(prompt, roster, true)
  const first = store.claimDiscussion(roster)!
  assert.equal(first.agentId, 'qa')
  assert.equal(first.context.triggerId, 5)
  store.saveDiscussion(prompt, roster, true)
  assert.ok(store.finishDiscussion(first, silent))
  assert.ok(store.finishDiscussion(store.claimDiscussion(roster)!, silent))
  assert.equal(detail().messages.length, 5)
  assert.equal(detail().allSilent, true)
  assert.equal(detail().failed, 0)
  assert.equal(discussionDue(db), null)
})

test('leases survive restarts, serialize one Work and roll back publication failures', async (t) => {
  const { store, db, open, decide, advance, detail } = await fixture(t)
  const remote = { qa: 'tester' }
  for (let i = 1; i <= 2; i++) {
    store.saveWork(create(), remote, true)
    decide('qa')
  }
  const first = store.claimDiscussion(remote)!
  const other = open()
  t.after(() => other.close())
  const second = other.claimDiscussion(remote)!
  assert.deepEqual([first.workId, second.workId], [1, 2])
  assert.equal(discussionDue(db), first.leaseUntil)
  assert.equal(other.claimDiscussion(remote), undefined)
  other.finishDiscussion(second, note('Only Work two.'))
  advance()
  const retry = other.claimDiscussion(remote)!
  assert.equal(retry.id, first.id)
  assert.deepEqual(retry.context.messages, [])
  assert.equal(store.finishDiscussion(first, note('expired')), false)
  db.exec(`CREATE TRIGGER deny_post BEFORE INSERT ON discussion_messages
    BEGIN SELECT RAISE(ABORT,'write failed'); END`)
  assert.throws(() => other.finishDiscussion(retry, note('retry')), /write failed/)
  db.exec('DROP TRIGGER deny_post')
  assert.equal(detail().pending, 1)
  assert.ok(other.finishDiscussion(retry, note('retry')))
  assert.equal(store.finishDiscussion(retry, note('twice')), false)
  assert.equal(detail().messages.length, 1)
  assert.equal(discussionDue(db), null)
})

test('only the current Work revision and current joined model may publish', async (t) => {
  const { store, db, decide, detail } = await fixture(t)
  const remote = { qa: 'tester' }
  store.saveWork(create(), remote, true)
  const latest = decide('qa')
  const paused = store.claimDiscussion(remote)!
  store.saveParticipation({ ...target(), action: 'pause', agentId: 'qa', latest }, remote, true)
  assert.equal(store.finishDiscussion(paused, note('stale')), false)
  assert.throws(
    () => store.saveDiscussion({ ...target(), action: 'discuss' }, remote, true),
    WorkConflict,
  )
  const pauseId = Number(
    db.prepare("SELECT id FROM agent_decisions WHERE action='paused'").get()?.id,
  )
  store.saveParticipation(
    { ...target(), action: 'resume', agentId: 'qa', latest: pauseId },
    remote,
    true,
  )
  decide('qa')
  assert.equal(store.claimDiscussion({ qa: 'new model' }), undefined)
  assert.equal(store.claimDiscussion(remote), undefined)
  const ask = { ...target(), action: 'discuss' as const }
  store.saveDiscussion(ask, remote, true)
  const superseded = store.claimDiscussion(remote)!
  store.saveDiscussion({ ...target(), ...note('New context') }, remote, true)
  assert.equal(store.finishDiscussion(superseded, note('old answer')), false)
  const previous = store.claimDiscussion(remote)!
  store.saveWork(
    { ...target(), action: 'edit', definition: { ...create().definition, project: 'Team B' } },
    remote,
    true,
  )
  assert.equal(store.finishDiscussion(previous, note('old project')), false)
  decide('qa')
  const moved = store.claimDiscussion(remote)!
  assert.deepEqual(moved.context.messages, [])
  assert.equal(detail().messages.length, 1)
  store.saveWork(
    { ...target(1, 2), action: 'transition', state: { status: 'cancelled', reason: 'closed' } },
    remote,
    true,
  )
  assert.equal(store.finishDiscussion(moved, note('closed')), false)
  assert.throws(() => store.saveDiscussion({ ...target(1, 3), ...note('late') }), WorkConflict)
  store.saveDiscussion(ask, remote, true)
  assert.equal(discussionDue(db), null)
})

test('private replies cancel a discussion without prompting a model', async (t) => {
  const { store, db, decide } = await fixture(t)
  const remote = { qa: 'tester' }
  const key = 'a'.repeat(64)
  store.personalWork({ key, reason: 'command', create: true })
  assert.equal(discussionDue(db), null)
  store.saveParticipation(
    { ...target(), action: 'review', latest: null, agentId: 'qa' },
    remote,
    true,
  )
  const latest = decide('qa')
  const job = store.claimDiscussion(remote)!
  assert.doesNotMatch(JSON.stringify(job.context), new RegExp(key))
  store.personalWork({ key: 'b'.repeat(64), parent: key, reason: 'reply', create: false })
  assert.equal(store.finishDiscussion(job, note('stale')), false)
  assert.equal(discussionDue(db), null)
  assert.equal(store.claimDecision('qa'), undefined)
  assert.throws(
    () => store.saveDiscussion({ ...target(1, 2), action: 'discuss' }, remote, true),
    WorkConflict,
  )
  // A person can explicitly request a fresh decision without editing Work.
  store.saveParticipation(
    { ...target(1, 2), action: 'review', latest, agentId: 'qa' },
    remote,
    true,
  )
  const current = decide('qa')
  const next = store.claimDiscussion(remote)!
  assert.equal(next.workVersion, 2)
  assert.doesNotMatch(JSON.stringify(next.context), new RegExp(key + '|' + 'b'.repeat(64)))
  assert.throws(
    () =>
      store.saveParticipation(
        { ...target(1, 2), action: 'review', latest: current, agentId: 'qa' },
        remote,
        true,
      ),
    WorkConflict,
  )
})

test('failed reviews and watchers leave no scheduled turns even if a previous join remains', async (t) => {
  const { store, db, decide, detail } = await fixture(t)
  store.saveWork(create(), models, true)
  decide('design')
  decide('qa')
  const stale = store.claimDiscussion(models)!
  store.saveRequest({ ...target(), action: 'transition', status: 'fulfilled' }, models, true)
  assert.equal(store.finishDiscussion(stale, note('stale')), false)
  decide('qa', 'watch')
  assert.ok(store.finishDecision(store.claimDecision('design')!))
  assert.equal(detail().pending, 0)
  assert.equal(db.prepare('SELECT 1 FROM discussion_turns').get(), undefined)
  assert.equal(discussionDue(db), null)
  assert.throws(
    () => store.saveDiscussion({ ...target(1, 2), action: 'discuss' }, models, true),
    WorkConflict,
  )
})

test('invalid model answers leave no message or follow-up and require a fresh trigger', async (t) => {
  const { store, db, decide, detail } = await fixture(t)
  const remote = { qa: 'tester' }
  store.saveWork(create(), remote)
  decide('qa')
  assert.equal(store.claimDiscussion(remote), undefined)
  const forged = { ...note('forged'), agentId: 'design' }
  assert.equal(discussionResponse.safeParse(forged).success, false)
  const invalid: (DiscussionResponse | undefined)[] = [
    undefined,
    forged,
    note('self', ['qa']),
    note('unjoined', ['investigator']),
    note('unseen', [], 99),
  ]
  for (const answer of invalid) {
    store.saveDiscussion({ ...target(), action: 'discuss' }, remote, true)
    const job = store.claimDiscussion(remote)!
    assert.ok(store.finishDiscussion(job, answer))
    assert.equal(detail().failed, 1)
    assert.equal(detail().pending, 0)
    assert.equal(detail().messages.length, 0)
    assert.equal(discussionDue(db), null)
  }
})

test('prompt budget prioritizes the trigger and an old reply target and excludes offline text', async (t) => {
  const { store, decide, detail } = await fixture(t)
  const remote = { qa: 'tester' }
  const work = create()
  work.definition.objective = 'น'.repeat(4000)
  work.definition.acceptanceCriteria = Array(12).fill('ก'.repeat(500))
  store.saveWork(work, remote, true)
  decide('qa')
  store.saveDiscussion({ ...target(), ...note('Offline only'), kind: 'blocker' }, remote)
  store.saveDiscussion({ ...target(), ...note('Older target') }, remote, true)
  store.saveDiscussion({ ...target(), ...note('Still open'), kind: 'commitment' }, remote, true)
  store.saveDiscussion({ ...target(), ...note('Resolved'), kind: 'blocker' }, remote, true)
  store.saveDiscussion({ ...target(), action: 'resolve', messageId: 4 }, remote, true)
  store.saveDiscussion(
    { ...target(), ...note('Waiting on a design spec'), kind: 'dependency' },
    remote,
    true,
  )
  for (let i = 0; i < 24; i++)
    store.saveDiscussion({ ...target(), ...note('ว'.repeat(2000)) }, remote, true)
  store.saveDiscussion({ ...target(), ...note('Trigger', [], 2) }, remote, true)
  const job = store.claimDiscussion(remote)!
  assert.ok(Buffer.byteLength(JSON.stringify(job.context)) <= 40000)
  assert.equal(job.context.triggerId, 30)
  assert.equal(job.context.messages[0]?.text, 'Older target')
  assert.equal(job.context.messages[1]?.text, 'Still open')
  assert.equal(job.context.messages[2]?.kind, 'dependency')
  assert.doesNotMatch(JSON.stringify(job.context), /Offline only|Resolved/)
  assert.equal(job.context.messages.at(-1)?.text, 'Trigger')
  assert.equal(detail().messages.length, 30)
  assert.ok(store.finishDiscussion(job, note('not visible', [], 1)))
  assert.equal(detail().failed, 1)
})
