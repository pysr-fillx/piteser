import assert from 'node:assert/strict'
import { brief, inboxKey, inboxTarget, type Command } from '@piteser/core'
import { toolsResult } from '@piteser/core/operations/tools'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

// A direct lookup has no chat turn. Its original authenticated account must
// follow each separately approved Inbox replacement, including web retries.
export default scenario('lookup-scope', async (sim) => {
  for (const source of ['slack', 'telegram'] as const) {
    const calls: string[] = []
    const original = 'Canary-Private-Query'
    const retry = 'Canary-Private-Retry'
    const app = await sim.boot({
      channels: { slack: true, telegram: true },
      services: {
        connections: [{ id: 'github', available: true, description: 'Scripted GitHub' }],
        async lookup(service, query) {
          calls.push(query)
          assert.equal(service, 'github')
          if (query === retry && calls.filter((item) => item === retry).length <= 2)
            throw new Error('Scripted local failure')
          return [{ title: 'Canary-Private-Result' }]
        },
      },
    })
    const owner =
      source === 'slack' ? (['TTEAM', 'AAPP', 'UOWNER'] as const) : (['42', '101'] as const)
    const other =
      source === 'slack' ? (['TTEAM', 'AAPP', 'UOTHER'] as const) : (['42', '202'] as const)
    const bind = (account: typeof owner | typeof other) =>
      createChannelHandler(app.agent).bindAccount!(source, account)
    let sequence = 0
    const dm = (text: string, account: typeof owner | typeof other = owner) =>
      createChannelHandler(app.agent)({
        source,
        account,
        conversation: ['private', 'main'],
        deliveryId: 'dm-' + ++sequence,
        text,
      })
    const web = (command: Command, status = 200) =>
      app.send('/api/commands', { requestId: 'web-' + ++sequence, command }, status)
    async function state() {
      const response = await fetch(app.origin + '/api/state', {
        headers: { origin: app.origin, cookie: app.cookie, connection: 'close' },
      })
      assert.equal(response.status, 200)
      return response.text()
    }
    const ids: string[] = []
    async function request(query: string) {
      assert.ok((await dm('github ' + query))?.includes(query))
      const item = app.agent
        .snapshot()
        .approvals.find((row) => row.action.kind === 'search' && row.action.query === query)
      assert.ok(item)
      assert.equal(item.threadId, undefined)
      ids.push(item.id)
      return item.id
    }
    function replacement(id: string) {
      const inbox = brief(app.agent.snapshot(), sim.now())
      const item = inbox.decisions.find((row) => row.kind === 'approval' && row.value.id === id)
      assert.equal(item?.kind, 'approval')
      assert.equal(item.value.status, 'failed')
      const { expected } = inboxTarget(item, inbox.records.get(inboxKey(item)))
      return {
        type: 'inbox.search',
        kind: 'approval',
        id,
        expected,
        resolution: 'request',
      } as const
    }
    async function hidden(pending: string[], failed?: ReturnType<typeof replacement>) {
      const revision = app.store.revision
      const count = calls.length
      bind(other)
      const body = await state()
      assert.doesNotMatch(body, /Canary-Private|accountKey|account_key/)
      for (const id of ids) assert.ok(!body.includes(id))
      assert.equal(await dm('approvals', other), 'No pending approvals.')
      const tools = await app.read('tools', toolsResult)
      assert.equal(tools.tools.find((tool) => tool.id === 'github')?.activity, undefined)
      for (const id of pending) {
        for (const approve of [true, false]) {
          assert.match(
            (await dm((approve ? 'approve ' : 'deny ') + id, other)) ?? '',
            /No matching ID/,
          )
          await web({ type: 'approval.decide', id, approve }, 409)
        }
        assert.equal(await dm('approve ' + id), null)
        assert.equal(app.store.read('approval', id)?.status, 'pending')
      }
      if (failed) await web(failed, 409)
      assert.equal(app.store.revision, revision)
      assert.equal(calls.length, count)
    }

    bind(owner)
    const first = await request(original)
    assert.match((await dm('approvals'))!, /Canary-Private-Query/)
    assert.ok((await state()).includes(first))
    await hidden([first])
    assert.deepEqual(calls, [])
    bind(owner)
    const failed = await request(retry)
    assert.match((await dm('approve ' + failed))!, /Search failed/)
    let prepare = replacement(failed)
    await hidden([first], prepare)
    assert.deepEqual(calls, [retry])
    sim.step('A replacement owner cannot inspect or decide the original direct lookup', source)

    for (let attempt = 1; attempt <= 2; attempt++) {
      bind(owner)
      await web(prepare)
      const id = app.store.read('inbox', 'approval:' + prepare.id)?.replacementId
      assert.ok(id)
      ids.push(id)
      assert.equal(app.store.read('approval', id)?.source, 'web')
      assert.equal(calls.length, attempt)
      await app.restart()
      // A disconnected personal workspace retains its own local history.
      const local = await state()
      for (const previous of ids) assert.ok(local.includes(previous))
      await hidden([first, id])
      bind(owner)
      assert.match((await dm('approvals'))!, /Canary-Private-Retry/)
      await web({ type: 'approval.decide', id, approve: true })
      if (attempt === 1) prepare = replacement(id)
      else assert.equal(app.store.read('approval', id)?.status, 'completed')
    }
    assert.match((await dm('approve ' + first))!, /Canary-Private-Result/)
    assert.deepEqual(calls, [retry, retry, retry, original])
    assert.equal(app.store.read('approval', first)?.status, 'completed')
    await hidden([])
    await app.restart()
    await hidden([])

    // Keep both accounts' records in the store while each one lists its own.
    assert.match((await dm('github Other-Query', other))!, /Other-Query/)
    const visible = app.agent.snapshot().approvals
    assert.equal(visible.length, 1)
    const otherId = visible[0]!.id
    assert.match((await dm('approvals', other))!, /Other-Query/)
    assert.doesNotMatch(await state(), /Canary-Private/)
    bind(owner)
    const restored = await state()
    assert.match(restored, /Canary-Private-Result/)
    assert.doesNotMatch(restored, /Other-Query/)
    assert.match((await dm('approve ' + otherId))!, /No matching ID/)
    await web({ type: 'approval.decide', id: otherId, approve: true }, 409)
    bind(other)
    assert.equal(await dm('deny ' + otherId, other), 'Request denied.')
    assert.deepEqual(calls, [retry, retry, retry, original])
    sim.step('Retry chains and completed results keep the original owner across restart', source)
  }
})
