import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { checkInstallation, readSettings, receiver, type SlackFetch } from '@piteser/slack'
import { createSlackReplies } from '../../packages/slack/src/replies.ts'
import { EventStore } from '../../apps/bot/src/store.ts'
import { auth, env, message, mention } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

export default scenario('slack-replies', async (sim) => {
  const config = {
    ...env,
    PITESER_SLACK_REPLIES: 'on',
    PITESER_SLACK_AGENT_URL: 'https://agent.example/v1/chat/completions',
    PITESER_SLACK_AGENT_MODEL: 'fixture',
    PITESER_SLACK_AGENT_API_KEY: 'private-agent-key',
  }
  const settings = readSettings(config)
  const reports: string[] = []
  const report = (msg: string) => {
    reports.push(msg)
    sim.step('diagnostic', msg)
  }
  let scopes = 'app_mentions:read,im:history'
  const posts: Record<string, string>[] = []
  const edits: Record<string, string>[] = []
  let rateLimitEdit = false
  let rejectPost = false
  let rejectBlocks = false
  const fetchImpl: SlackFetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + env.SLACK_BOT_TOKEN)
    if (url === 'https://slack.com/api/auth.test')
      return Response.json(auth, { headers: { 'x-oauth-scopes': scopes } })
    assert.ok(typeof init?.body === 'string')
    const body = Object.fromEntries(new URLSearchParams(init.body))
    assert.ok(!init.body.includes('private-agent-key'))
    if (url === 'https://slack.com/api/chat.postMessage') {
      sim.step('post', body)
      posts.push(body)
      if (rejectPost) return new Response('private slack error', { status: 503 })
      return Response.json({
        ok: true,
        channel: body.channel,
        ts: '1800000000.' + String(posts.length).padStart(6, '0'),
      })
    }
    assert.equal(url, 'https://slack.com/api/chat.update')
    sim.step('update', body)
    edits.push(body)
    if (rejectBlocks && body.blocks) return Response.json({ ok: false, error: 'invalid_blocks' })
    if (rateLimitEdit) {
      rateLimitEdit = false
      return new Response('', { status: 429, headers: { 'Retry-After': '2' } })
    }
    return Response.json({ ok: true })
  }
  const prompts: string[] = []
  const answers: ((text: string) => void)[] = []
  const agentFetch: typeof fetch = async (url, init) => {
    assert.equal(url, config.PITESER_SLACK_AGENT_URL)
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer private-agent-key')
    assert.equal(init?.redirect, 'error')
    assert.ok(typeof init?.body === 'string')
    const json = init.body
    assert.doesNotMatch(json, /xoxb-|xapp-|private-file|private-envelope|UOWNER|UBOT|TTEST/)
    const body = JSON.parse(json)
    assert.equal(body.model, 'fixture')
    assert.equal(body.messages.length, 2)
    const prompt = body.messages[1].content
    sim.step('agent', prompt)
    prompts.push(prompt)
    const { promise, resolve, reject } = Promise.withResolvers<Response>()
    init?.signal?.addEventListener('abort', () => reject(new Error('private interruption')), {
      once: true,
    })
    answers.push((content) => resolve(Response.json({ choices: [{ message: { content } }] })))
    return promise
  }

  const options = { fetchImpl, agentFetch, report, now: sim.now }
  const readOnly = readSettings(env)
  const initial = await checkInstallation(readOnly, fetchImpl)
  assert.equal(createSlackReplies(readOnly, initial, options), undefined)
  await assert.rejects(checkInstallation(settings, fetchImpl), /chat:write/)
  assert.throws(
    () => readSettings({ ...config, PITESER_SLACK_AGENT_URL: 'http://agent.example/v1' }),
    /PITESER_SLACK_AGENT_URL/,
  )
  scopes += ',chat:write'
  const identity = await checkInstallation(settings, fetchImpl)
  const replies = createSlackReplies(settings, identity, options)!
  let store = new EventStore(sim.directory)
  let failWrite = true
  const sink = createIngestor((event) => {
    if (failWrite) throw new Error('private storage error')
    const result = store.append(event)
    sim.step(result, event.eventId)
    return result
  })
  let acks = 0
  const receive = receiver(identity, sink.ingest, report, replies.enqueue)
  const deliver = (body: unknown, lost = false) =>
    receive({
      body,
      type: 'events_api',
      async ack() {
        sim.step('ack', ++acks)
        if (lost) throw new Error('private socket error')
      },
    })
  const dm = message(
    {
      text: sim.choose(['First prompt', '요약해 주세요']),
      files: [{ id: 'FTEST', name: 'private-file', user: 'UOWNER', mode: 'hosted' }],
    },
    { token: 'private-envelope' },
  )

  try {
    await deliver(dm)
    assert.equal(acks, 0)
    assert.equal(posts.length, 0)
    failWrite = false
    await deliver(dm, true)
    await sim.advance(0)
    assert.equal(posts[0]?.text, 'Thinking…')
    assert.equal(posts[0]?.channel, 'DDM')
    assert.equal(posts[0]?.thread_ts, undefined)
    assert.deepEqual(prompts, [dm.event.text])
    await deliver(dm)
    await deliver(message({ user: 'UOTHER' }, { event_id: 'foreign' }))
    await deliver(message({ user: 'UBOT' }, { event_id: 'self' }))
    await deliver(
      message({ ...mention.event, bot_id: 'BOTHER', user: 'UOTHER' }, { event_id: 'bot' }),
    )
    await deliver(message({ ...dm.event, text: '' }, { event_id: 'file' }))
    await deliver(message({ ...mention.event, text: '<@UBOT>' }, { event_id: 'bare' }))
    await deliver({})
    await sim.advance(2_000)
    assert.equal(posts.length, 1)
    assert.equal(edits.length, 0)
    assert.equal(acks, 8)

    // Another message can finish first. Its edit targets its own placeholder.
    await deliver(message({ ...mention.event, user: 'UOTHER' }, { event_id: 'second' }))
    await sim.advance(0)
    assert.equal(posts[1]?.channel, 'CTEST')
    assert.equal(posts[1]?.thread_ts, mention.event.thread_ts)
    assert.equal(prompts[1], 'ping')
    await sim.advance(400)
    answers[1]!('Thanks <!channel> & <@UFOO>')
    await sim.advance(0)
    assert.equal(edits[0]?.channel, 'CTEST')
    assert.equal(edits[0]?.ts, '1800000000.000002')
    assert.deepEqual(JSON.parse(edits[0]!.blocks!)[0].text, {
      type: 'mrkdwn',
      verbatim: true,
      text: 'Thanks &lt;!channel&gt; &amp; &lt;@UFOO&gt;',
    })
    assert.equal(JSON.parse(edits[0]!.blocks!).at(-1).elements[0].text, 'Took <1s')
    await sim.advance(59_600)
    assert.equal(edits.length, 1)
    rateLimitEdit = true
    answers[0]!('완료했습니다.')
    await sim.advance(0)
    assert.equal(edits[1]?.channel, 'DDM')
    assert.equal(edits[1]?.ts, '1800000000.000001')
    assert.equal(edits[1]?.text, '완료했습니다.\n\nTook 1m 2s')
    assert.deepEqual(JSON.parse(edits[1]!.blocks!).at(-1), {
      type: 'context',
      elements: [{ type: 'plain_text', text: 'Took 1m 2s' }],
    })
    await sim.advance(1999)
    assert.equal(edits.length, 2)
    await sim.advance(1)
    assert.deepEqual(edits[2], edits[1])
    store.close()
    store = new EventStore(sim.directory)
    await deliver(dm)
    await sim.advance(0)
    assert.equal(posts.length, 2)
    assert.equal(prompts.length, 2)

    await deliver(
      message(
        { type: 'app_mention', channel: 'CTEST', channel_type: 'channel', text: '<@UBOT> hello' },
        { event_id: 'timeout' },
      ),
    )
    await sim.advance(0)
    assert.equal(posts[2]?.thread_ts, dm.event.ts)
    await sim.advance(300_000)
    assert.match(edits[3]!.text!, /couldn’t finish.*\n\nTook 5m 0s/)
    rejectPost = true
    await deliver(message({ text: 'no placeholder' }, { event_id: 'rejected' }))
    await sim.advance(0)
    assert.equal(posts.length, 4)
    assert.equal(prompts.length, 3)
    rejectPost = false
    await deliver(message({ text: 'long answer' }, { event_id: 'long' }))
    await sim.advance(0)
    rejectBlocks = true
    const long = 'a'.repeat(2998) + '🌏'
    answers[3]!(long)
    await sim.advance(0)
    assert.equal(JSON.parse(edits[4]!.blocks!)[1].text.text, '🌏')
    assert.equal(edits[5]?.blocks, undefined)
    assert.equal(edits[5]?.ts, edits[4]?.ts)
    assert.equal(edits[5]?.text, long + '\n\nTook &lt;1s')
    rejectBlocks = false
    await deliver(message({ text: 'empty answer' }, { event_id: 'empty' }))
    await sim.advance(0)
    answers[4]!('  ')
    await sim.advance(0)
    assert.match(edits[6]!.text!, /couldn’t finish/)
    await deliver(message({ thread_ts: '1700000000.000200' }, { event_id: 'last' }))
    await sim.advance(0)
    assert.equal(posts[6]?.thread_ts, '1700000000.000200')
    await replies.stop()
    assert.match(edits[7]!.text!, /Reply interrupted/)
    assert.equal(edits[7]?.ts, '1800000000.000007')
    assert.doesNotMatch(JSON.stringify([reports, edits]), /private|xoxb|xapp/)
    sim.step('outcomes', sink.counts)
  } finally {
    await replies.stop()
    store.close()
  }
})
