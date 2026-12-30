import assert from 'node:assert/strict'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('read-scope', async (sim) => {
  const scope = { appId: 'ASIM', ownerId: 'UOWNER', teamId: 'TTEAM' }
  const account = { ...scope, send: () => assert.fail('Reading work cannot dispatch a reply') }
  const app = await sim.boot({ slack: account })
  const peer = await app.pair()
  const root = Math.floor(sim.now() / 1000) + '.123000'
  const mention = {
    appId: scope.appId,
    teamId: scope.teamId,
    threadTs: root,
    messageTs: root,
    eventId: 'EA',
    channelId: 'CTEAM',
    sender: 'human' as const,
    senderId: 'UMAYA',
    text: 'Follow the scoped invoice',
    originalText: '<@UBOT> Follow the scoped invoice',
  }
  await app.agent.slackInbox.receive(mention)
  const first = app.store.list('slackRequest')[0]!
  const lookup = { kind: 'slack' as const, id: first.id }
  const select = (timeline = false) => app.read('work', workResult, { lookup, timeline })
  const receipt = () => peer.read('intake', intakeResult, { focus: lookup })
  const plain = await select()
  assert.equal(plain.matching, 1)
  assert.equal(plain.items[0]?.events, undefined)
  const timeline = await select(true)
  assert.ok(timeline.items[0]?.events?.length)
  assert.deepEqual(await select(), plain)
  const visible = await receipt()
  assert.equal(visible.view, 'source')
  assert.deepEqual(visible.detail?.work, lookup)
  const revision = app.store.revision
  // The active account can change without any journal event.
  for (const field of ['teamId', 'ownerId', 'appId'] as const) {
    account[field] = scope[field] + 'OTHER'
    const hidden = await select(true)
    assert.equal(hidden.total, 0)
    const intake = await receipt()
    assert.equal(intake.view, 'source')
    assert.equal(intake.detail, null)
    const history = await peer.read('activity', activityResult, { work: lookup })
    assert.equal(history.selected, null)
    assert.equal(history.entries.length, 0)
    account[field] = scope[field]
    assert.deepEqual(await receipt(), visible)
    assert.deepEqual(await select(), plain)
  }
  assert.equal(app.store.revision, revision)
  sim.step('Every view respects the current account and the requested timeline shape')
  await app.agent.slackInbox.receive({
    ...mention,
    messageTs: root.slice(0, -1) + '1',
    eventId: 'EB',
    text: 'Any update?',
    originalText: 'Any update?',
  })
  const next = await receipt()
  assert.equal(next.view, 'source')
  assert.equal(next.detail?.context.total, 2)
  const reply = app.store.list('slackRequest').find((r) => r.id !== first.id)!
  const follow = await peer.read('work', workResult, { lookup: { kind: 'slack', id: reply.id } })
  assert.equal(follow.items[0]?.id, first.id)
  const create = { type: 'task.create', title: 'Temporary store entry' }
  await app.send('/api/commands', { requestId: 'scope-create', command: create })
  const task = { kind: 'task' as const, id: app.store.list('task')[0]!.id }
  assert.equal((await peer.read('work', workResult, { lookup: task })).matching, 1)
  await peer.send('/api/commands', {
    requestId: 'scope-delete',
    command: { type: 'task.delete', id: task.id },
  })
  assert.equal((await app.read('work', workResult, { lookup: task })).matching, 0)
  sim.step('New receipts and deletions invalidate all references on both paired clients')
})
