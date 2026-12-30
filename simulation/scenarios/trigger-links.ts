import assert from 'node:assert/strict'
import { attachment, type Command } from '@piteser/core'
import { automationsResult } from '@piteser/core/operations/automations'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

// A manual Slack handoff is a Board record but its primary work is still
// the conversation. Every reader must resolve the trigger to the same owner.
export default scenario('trigger-links', async (sim) => {
  const slack = {
    teamId: 'TTEAM',
    appId: 'AAPP',
    ownerId: 'UOWNER',
    send: () => assert.fail('Unexpected send'),
  }
  const app = await sim.boot({ slack })
  let sequence = 0
  const command = (command: Command, status = 200) =>
    app.send('/api/commands', { requestId: 'trigger-' + ++sequence, command }, status)
  await command({
    type: 'workflow.create',
    definition: {
      title: 'Audit reports',
      brief: 'Check local evidence.',
      finish: 'Summarize privately.',
      inputs: ['Period'],
      specialistIds: ['reviewer'],
    },
  })
  const job = app.store.list('workflow')[0]!
  await command({
    type: 'schedule.create',
    workflowId: job.id,
    workflowVersion: job.version,
    trigger: { kind: 'event', event: 'discussion.completed' },
  })
  const focus = { kind: 'schedule' as const, id: app.store.list('schedule')[0]!.id }
  const ts = '1731000000.010000'
  await app.agent.slackInbox.receive({
    appId: slack.appId,
    teamId: slack.teamId,
    channelId: 'CTEAM',
    threadTs: ts,
    messageTs: ts,
    eventId: 'E1',
    sender: 'human',
    senderId: 'UMAYA',
    text: 'Review December.',
  })
  const request = app.store.list('slackRequest')[0]!
  const origin = { kind: 'slack', id: request.id }
  const lookup = { kind: 'discussion', id: 'brief-' + request.id }
  await command({
    type: 'discussion.delegate',
    id: lookup.id,
    create: { title: 'Review the report', body: 'Check local evidence.' },
    coordinator: app.store.read('bot', 'piteser')!,
    specialists: [app.store.read('bot', 'reviewer')!],
  })
  await sim.advance(0)
  const unread = app.agent.snapshot().unread?.find((mark) => mark.id === lookup.id)
  assert.ok(unread)
  const upload = await fetch(app.origin + '/api/attachments', {
    method: 'POST',
    headers: {
      cookie: app.cookie,
      origin: app.origin,
      'x-file-name': 'evidence.txt',
      'content-type': 'text/plain',
      connection: 'close',
    },
    body: 'Supporting evidence for the first owner.',
  })
  assert.equal(upload.status, 200)
  const file = attachment.parse(await upload.json())
  await command({
    type: 'discussion.comment',
    id: lookup.id,
    body: 'Attached report',
    attachmentIds: [file.id],
  })

  async function inspect(visible: boolean) {
    // The original Board URL, download and timeline are separate routes.
    // A client holding a prior link must not bypass the same source scope.
    for (const [kind, id] of [
      ['discussions', lookup.id],
      ['attachments', file.id],
    ]) {
      const result = await fetch(app.origin + '/api/' + kind + '/' + id, {
        headers: { cookie: app.cookie, origin: app.origin, connection: 'close' },
      })
      assert.equal(result.status, visible ? 200 : 404)
      assert.equal(
        (await result.text()).includes(
          kind === 'attachments' ? 'Supporting evidence' : 'Attached report',
        ),
        visible,
      )
    }
    const state = app.agent.snapshot()
    assert.equal(
      state.discussions.some((item) => item.id === lookup.id),
      visible,
    )
    assert.equal(
      state.unread?.some((mark) => mark.id === lookup.id),
      visible,
    )
    const timeline = JSON.stringify(await app.send('/api/timeline', {}))
    assert.equal(timeline.includes(lookup.id), visible)
    if (!visible) {
      const before = app.store.revision
      await command({ type: 'discussion.comment', id: lookup.id, body: 'From an old link' }, 404)
      await command(
        { type: 'result.seen', kind: 'discussion', id: lookup.id, revision: unread!.revision },
        404,
      )
      assert.equal(app.store.revision, before)
    }
    const { selected } = await app.read('automations', automationsResult, { focus })
    assert.equal(selected?.kind, 'schedule')
    assert.equal(selected.checks.length, 1)
    const [check] = selected.checks
    assert.ok(check?.pending)
    const outcome = check.pending.work
    assert.equal(outcome.kind, 'question')
    assert.deepEqual(check.triggeredBy, visible ? origin : undefined)
    const source = await app.read('intake', intakeResult, {
      focus: { ...focus, entry: check.entry },
    })
    assert.equal(source.view, 'source')
    assert.deepEqual(source.detail?.triggeredBy, visible ? origin : undefined)
    const original = await app.read('work', workResult, { lookup })
    const draft = (await app.read('work', workResult, { lookup: outcome })).items[0]!
    if (visible) {
      const item = original.items[0]!
      assert.equal(item.id, origin.id)
      assert.equal(item.related?.[0]?.id, outcome.id)
      assert.equal(item.related?.[0]?.relation, 'followup')
      assert.equal(draft.related?.[0]?.id, origin.id)
      assert.equal(draft.related?.[0]?.kind, 'slack')
      assert.equal(draft.related?.[0]?.relation, 'trigger')
    } else {
      assert.equal(original.items.length, 0)
      assert.equal(draft.related, undefined)
    }
    sim.step('Follow the assignment alias only inside the originating installation', { visible })
  }
  await inspect(true)
  await command({ type: 'slack.dismiss', id: request.id, version: request.version })
  await app.restart()
  await inspect(true)
  const dismissed = (await app.read('work', workResult, { lookup })).items[0]!
  assert.equal(dismissed.status, 'cancelled')
  assert.equal(dismissed.review, undefined)
  await app.restart({ slack: { ...slack, ownerId: 'UOTHER' } })
  await inspect(false)
  await app.restart({ slack })
  await inspect(true)
})
