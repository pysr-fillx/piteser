import assert from 'node:assert/strict'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { createChannelHandler, type ChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { slackMessages } from '../../apps/bot/src/channels/slack.ts'
import { createTelegramChannel } from '../../apps/bot/src/channels/telegram.ts'
import { identity, message } from '../../demo/fixture.ts'
import { makeRouter } from '../../packages/slack/src/router.ts'
import { scenario } from '../harness.ts'

// getMe binds the installation even on a quiet restart. A failed send is
// ambiguous to the caller and must retain its exact attempt across rebinds.
async function telegram(
  handle: ChannelHandler,
  bot: number,
  owner: number,
  post?: { id: number; text: string; lost: boolean },
) {
  const drained = Promise.withResolvers<void>()
  let polled = false
  let sent = 0
  const channel = createTelegramChannel({ botToken: bot + ':fixture', ownerId: owner }, handle, {
    report: () => {},
    async fetchImpl(input, init) {
      const path = new URL(input instanceof Request ? input.url : input).pathname
      if (path.endsWith('/getMe'))
        return Response.json({ ok: true, result: { id: bot, is_bot: true } })
      if (path.endsWith('/sendMessage')) {
        sent++
        assert.ok(post)
        if (post.lost) throw new Error('Scripted loss')
        return Response.json({
          ok: true,
          result: { chat: { id: owner, type: 'private' }, message_id: post.id + 50 },
        })
      }
      assert.ok(path.endsWith('/getUpdates'))
      if (!polled && post) {
        polled = true
        return Response.json({
          ok: true,
          result: [
            {
              update_id: post.id,
              message: {
                message_id: post.id,
                chat: { id: owner, type: 'private' },
                from: { id: owner, is_bot: false },
                text: post.text,
              },
            },
          ],
        })
      }
      drained.resolve()
      return new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }),
      )
    },
  })
  await channel.start()
  try {
    await drained.promise
    assert.equal(sent, post ? 1 : 0)
  } finally {
    await channel.stop()
  }
}

export default scenario('direct-accounts', async (sim) => {
  for (const source of ['slack', 'telegram'] as const) {
    const context: string[] = []
    const app = await sim.boot({
      channels: { slack: true, telegram: true },
      models: {
        providers: () => [
          { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
        ],
        async *generate(input) {
          context.push(JSON.stringify([input.history, input.memories, input.tasks]))
          if (input.prompt === 'Propose work')
            yield '{"piteser":{"kind":"task","title":"PRIVATE assignment"}}'
          else yield 'Saved response'
        },
      },
    })
    const active = { ...identity, send: () => assert.fail('Unexpected public delivery') }
    const bind = async (change: 'owner' | 'installation' | 'original') => {
      if (source === 'slack') {
        active.ownerId = change === 'owner' ? 'UOTHER' : identity.ownerId
        active.appId = change === 'installation' ? 'AOTHER' : identity.appId
        if (!app.agent.slackInbox.visibilityKey) app.agent.slackInbox.bind(active)
      } else
        await telegram(
          createChannelHandler(app.agent),
          change === 'installation' ? 7002 : 7001,
          change === 'owner' ? 9002 : 9001,
        )
    }
    async function post(id: number, prompt: string, lost = false, other = false) {
      const handle = createChannelHandler(app.agent)
      const text = 'ask ' + prompt
      if (source === 'telegram')
        return telegram(handle, 7001, other ? 9002 : 9001, { id, text, lost })
      const route = makeRouter(
        active,
        slackMessages(handle),
        (_reply, tracked) => {
          assert.ok(tracked)
          if (lost) throw new Error('Scripted loss')
        },
        () => {},
      )
      const event = message({ user: active.ownerId, text }, { event_id: 'Ev' + id })
      assert.equal(await route(event), lost ? 'failed' : 'sent')
    }
    let request = 0
    const command = (command: object, status = 200) =>
      app.send('/api/commands', { requestId: 'account-' + ++request, command }, status)
    const read = async (path: string, status = 200) => {
      const response = await fetch(app.origin + path, {
        headers: { origin: app.origin, cookie: app.cookie, connection: 'close' },
      })
      const body = await response.text()
      assert.equal(response.status, status)
      return body
    }
    const web = (threadId: string, runId: string) =>
      app.agent.run(
        {
          threadId,
          runId,
          provider: 'cod',
          model: 'test',
          prompt: 'Private web continuation',
        },
        'web',
        () => {},
      )
    await web('web', 'web-original')
    await bind('original')
    await post(1, 'PRIVATE question', true)
    const original = app.store.list('directReply')[0]!
    assert.equal(original.status, 'unknown')
    const { id, threadId } = original
    const work = { kind: 'thread', id: threadId } as const
    const check = {
      type: 'delivery.assess',
      source,
      threadId,
      id,
      revision: app.store.revision,
      observation: 'found',
    }
    const focus = { ...work, entry: id }
    const lookup = () => app.read('work', workResult, { lookup: work, replyOffset: 0 })
    const detail = () => app.read('intake', intakeResult, { focus })
    const activity = () =>
      app.read('activity', activityResult, { work, stage: 'delivery', attempt: id })
    const threadPath = '/api/threads/' + threadId
    await post(2, 'Harbor is our app.')
    const memory = app.agent.snapshot().memories[0]!
    assert.equal(memory.learned?.threadId, threadId)
    await post(3, 'Propose work')
    const accepted = app.agent.snapshot().approvals[0]!
    await command({ type: 'approval.decide', id: accepted.id, approve: true })
    const task = app.agent.snapshot().tasks[0]!
    await post(4, 'Propose work')
    const pending = app.agent.snapshot().approvals.find((a) => a.status === 'pending')!
    async function visible() {
      assert.equal((await lookup()).replies?.counts.unknown, 1)
      const intake = await detail()
      assert.equal(intake.view, 'source')
      assert.deepEqual(intake.detail?.work, work)
      assert.equal((await activity()).entries.length, 2)
      assert.match(await read(threadPath), /PRIVATE question/)
      const state = await read('/api/state')
      assert.ok(state.includes(pending.id) && state.includes(task.id) && state.includes(memory.id))
      assert.doesNotMatch(state, /accountKey|account_key/)
    }
    async function hidden() {
      const before = app.store.revision
      assert.equal((await lookup()).matching, 0)
      assert.equal(
        (await app.read('work', workResult, { lookup: { kind: 'task', id: task.id } })).matching,
        0,
      )
      const intake = await detail()
      assert.equal(intake.view, 'source')
      assert.equal(intake.detail, null)
      const feed = await app.read('intake', intakeResult, { search: 'PRIVATE question' })
      assert.equal(feed.view, 'feed')
      assert.deepEqual(feed.entries, [])
      assert.equal((await activity()).selected, null)
      assert.deepEqual((await activity()).entries, [])
      await read(threadPath, 404)
      const state = await read('/api/state')
      const timeline = JSON.stringify(await app.send('/api/timeline', {}))
      for (const key of [
        id,
        threadId,
        accepted.id,
        pending.id,
        memory.id,
        task.id,
        'PRIVATE',
        'Harbor',
      ]) {
        assert.ok(!state.includes(key))
        assert.ok(!timeline.includes(key))
      }
      assert.match(await read('/api/threads/web'), /Private web continuation/)
      await command(check, 409)
      await command({ type: 'approval.decide', id: pending.id, approve: true }, 409)
      await command({ type: 'memory.forget', id: memory.id }, 404)
      await command({ type: 'thread.rename', id: threadId, title: 'Replacement' }, 404)
      await command({ type: 'thread.delete', id: threadId }, 404)
      await assert.rejects(web(threadId, 'stale-private'), { status: 404 })
      assert.equal(app.store.revision, before)
    }
    await visible()
    for (const change of ['installation', 'owner'] as const) {
      await bind(change)
      await hidden()
      await bind('original')
      await visible()
    }
    await bind('owner')
    await post(1, 'What do you remember about me?', false, true)
    assert.doesNotMatch(context.at(-1)!, /PRIVATE|Harbor/)
    await hidden()
    sim.step(
      'Rotating an installation or owner revokes old DM reads and actions immediately',
      source,
    )
    await app.restart()
    await visible() // Local standalone mode retains the owner's private history.
    await bind('owner')
    await hidden()
    await bind('original')
    await visible()
    await command(check)
    assert.equal((await lookup()).replies?.counts.closed, 1)
    await post(5, 'PRIVATE disputed', true)
    const disputed = app.store.list('directReply')[0]!
    const revision = app.store.revision
    await web(threadId, disputed.id)
    await command({ ...check, id: disputed.id, revision }, 409)
    await post(6, 'Continue')
    assert.doesNotMatch(context.at(-1)!, /Private web continuation|PRIVATE disputed/)
    await bind('owner')
    assert.equal((await lookup()).matching, 0)
    await bind('original')
    await command({ type: 'thread.delete', id: threadId })
    await web(threadId, 'replacement')
    await bind('owner')
    assert.match(await read(threadPath), /Private web continuation/)
    assert.equal((await activity()).selected, null)
    await command(check, 409)
    sim.step(
      'Restart, conflicting legacy receipts and deletion preserve the intended account boundary',
      source,
    )
  }
})
