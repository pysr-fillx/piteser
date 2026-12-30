import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Agent, Store, type Notice } from '@piteser/agent'
import {
  slackDisplayText,
  type ChatContext,
  type SlackMention,
  type SlackMentionTransport,
} from '@piteser/core'

const account = { appId: 'AONE', teamId: 'TONE', ownerId: 'UOWNER' }
const labels: Record<string, string> = {
  CMINE: 'cashmine-team-ai',
  UDEV: 'Dev',
  WQA: 'QA',
  BAGENT: 'Atlas',
  USPOOF: 'FillX',
}
const limits = { timeout: 5000 }
function message(n: number, extra: Partial<SlackMention> = {}): SlackMention {
  return {
    appId: account.appId,
    teamId: account.teamId,
    channelId: 'CMINE',
    sender: 'bot',
    senderId: 'BAGENT',
    threadTs: '1234.0001',
    eventId: 'event' + n,
    messageTs: '1234.' + n,
    text: '<@UDEV> <@WQA> Please investigate why the weekly AWS analytics job failed.',
    ...extra,
  }
}

function start(
  t: TestContext,
  options: {
    directory?: string
    enabled?: boolean
    hold?: Promise<void>
    available?: boolean
    transport?: Partial<SlackMentionTransport>
  } = {},
) {
  const calls: ChatContext[] = []
  const reads: [string, boolean | undefined][] = []
  const external: string[] = []
  const store = new Store(options.directory ?? ':memory:')
  const agent = new Agent(
    store,
    {
      providers: () => [
        {
          id: 'cod',
          label: 'Local',
          models: ['local'],
          defaultModel: 'local',
          available: options.available ?? true,
        },
      ],
      async *generate(input) {
        calls.push(input)
        await options.hold
        yield '{"piteser":{"kind":"task","title":"untrusted"}}'
      },
    },
    {
      connections: [],
      lookup: async () => {
        external.push('lookup')
        return []
      },
      specialists: {
        scopes: {},
        async read(bot, _text, _signal, aws) {
          reads.push([bot, aws])
          return 'read-only project match'
        },
      },
      slackVerification: {
        select() {
          external.push('history')
          return undefined
        },
        verify: () => assert.fail('history'),
      },
    },
    { slack: true, telegram: false },
  )
  let closed = false
  async function close() {
    if (!closed) await agent.close()
    closed = true
  }
  t.after(close)
  const events: Notice[] = []
  store.subscribe((e) => events.push(e))
  agent.slackInbox.bind(
    {
      ...account,
      lookupLabel: async (id) => labels[id],
      send: async () => {
        external.push('send')
        return 'sent'
      },
      ...options.transport,
    },
    options.enabled ?? true,
    false, // The local-only (PITESER_SLACK_DECISIONS=0) handoff path.
  )
  function wait(type: Notice['type'], count = 1) {
    return t.waitFor(
      () => {
        assert.equal(events.filter((e) => e.type === type).length, count)
        return true
      },
      { interval: 5, timeout: 3000 },
    )
  }
  const receive = (m: SlackMention) => agent.slackInbox.receive(m)
  const requests = () => agent.snapshot().slackRequests!
  return { agent, calls, close, events, external, reads, receive, requests, store, wait }
}

test(
  'a Slack task starts one private research round and leaves the original reply pending',
  limits,
  async (t) => {
    const { agent, calls, events, external, reads, receive, requests, store, wait } = start(t)
    const task = message(1, { reviewOnly: true, researchOnly: true })
    await Promise.all([receive(task), receive(task), receive({ ...task, eventId: 'Retry' })])
    await wait('discussion.completed')
    const [request] = requests()
    assert.ok(request)
    assert.equal(request.text, task.text)
    assert.equal(request.status, 'pending')
    assert.equal(request.version, 1)
    assert.equal(request.delegated, true)
    assert.equal(request.boardQueued, undefined)
    assert.equal(request.senderLabel, 'Atlas')
    assert.equal(request.channelLabel, 'cashmine-team-ai')
    assert.deepEqual(request.userLabels, { UDEV: 'Dev', WQA: 'QA' })
    const id = 'brief-' + request.id
    const post = store.read('discussion', id)!
    assert.equal(post.fromSlack, true)
    assert.equal(post.title, 'Please investigate why the weekly AWS analytics job failed.')
    assert.equal(post.body, '@Dev @QA ' + post.title)
    assert.equal(post.commentCount, 3)
    assert.equal(post.run?.delegation?.workspace, undefined)
    assert.deepEqual(
      calls.map((c) => c.bot?.id),
      ['cashmine-engineer', 'cashmine-maintainer', 'piteser'],
    )
    assert.deepEqual(reads, [
      ['cashmine-engineer', false],
      ['cashmine-maintainer', false],
    ])
    for (const input of calls) {
      assert.equal(JSON.parse(input.prompt).post.author, 'Slack mention')
      assert.deepEqual(input.memories, [])
      assert.deepEqual(input.tasks, [])
      assert.deepEqual(input.history, [])
      assert.equal(input.patchRequest, undefined)
      assert.equal(input.attachments, undefined)
      assert.doesNotMatch(input.prompt, /UOWNER|BAGENT|CMINE|<@/)
    }
    assert.deepEqual(external, [])
    assert.equal(store.list('slackWork').length, 0)
    assert.equal(agent.snapshot().approvals.length + agent.snapshot().tasks.length, 0)
    assert.doesNotMatch(JSON.stringify(events), /UOWNER|BAGENT|UDEV|analytics/)
    assert.equal(events.filter((e) => e.type === 'slack.delegated').length, 1)
    await agent.dispatch('delete', { type: 'discussion.delete', id }, 'web', 'paired')
    await receive({ ...task, eventId: 'RetryAfterDeletion' })
    await tick()
    assert.equal(agent.snapshot().discussions.length, 0)
    assert.equal(requests()[0]?.delegated, undefined)
  },
)

test(
  'new mentions across channels queue in order, with no name-based project access or double work',
  limits,
  async (t) => {
    const gate = Promise.withResolvers<void>()
    const { agent, calls, receive, requests, store, wait } = start(t, { hold: gate.promise })
    try {
      await receive(
        message(1, {
          sender: 'human',
          senderId: 'UDEV',
          text: 'Please review FillX chart failures.',
        }),
      )
      await wait('discussion.started')
      await receive(
        message(2, {
          channelId: 'GNEW',
          sender: 'owner',
          senderId: 'UOWNER',
          text: '<@USPOOF> Please review release milestones.',
        }),
      )
      await receive(message(3, { channelId: 'GNEW', text: 'Please review the third report.' }))
      await tick()
      const third = requests()[0]!
      assert.equal(third.boardQueued, true)
      assert.equal(store.discussions().length, 1)
      await agent.dispatch(
        'dismiss',
        { type: 'slack.dismiss', id: third.id, version: third.version },
        'web',
        'paired',
      )
    } finally {
      gate.resolve()
    }
    await wait('discussion.completed', 2)
    await wait('slack.delegation_skipped')
    assert.equal(store.discussions().length, 2)
    assert.deepEqual(
      calls.map((c) => c.bot?.id),
      ['fillx-engineer', 'piteser', 'planner', 'reviewer', 'piteser'],
    )
    assert.equal(requests().filter((item) => item.delegated).length, 2)
    assert.deepEqual(store.list('slackWork'), [])
  },
)

test(
  'labels can arrive after dismissal without overwriting consent or leaking Slack markup',
  limits,
  async (t) => {
    const gate = Promise.withResolvers<void>()
    const { agent, calls, receive, requests, wait } = start(t, {
      transport: {
        async lookupLabel(id) {
          await gate.promise
          if (id === 'WQA') throw new Error('scope unavailable')
          return labels[id]
        },
      },
    })
    try {
      await receive(
        message(1, { text: '<@UDEV> <@WQA|Owner> connection check, no task attached.' }),
      )
      const item = requests()[0]!
      await agent.dispatch(
        'dismiss',
        { type: 'slack.dismiss', id: item.id, version: 1 },
        'web',
        'paired',
      )
    } finally {
      gate.resolve()
    }
    await wait('slack.labels_resolved')
    const request = requests()[0]!
    assert.equal(request.status, 'dismissed')
    assert.equal(request.version, 2)
    assert.equal(
      slackDisplayText(request.text, request.userLabels),
      '@Dev @teammate connection check, no task attached.',
    )
    assert.equal(calls.length, 0)
  },
)

test(
  'enabling automation resolves saved tags without replay and resumes only committed queue entries',
  limits,
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'piteser-board-'))
    const first = start(t, {
      directory,
      enabled: false,
      transport: { lookupLabel: async () => undefined },
    })
    await first.receive(message(1))
    await first.close()
    const second = start(t, { directory })
    await second.wait('slack.labels_resolved')
    assert.equal(second.requests()[0]?.userLabels?.UDEV, 'Dev')
    assert.equal(second.store.discussions().length, 0)
    await second.receive(message(2))
    await second.close()
    const other = start(t, { directory, transport: { ownerId: 'UDIFFERENT' } })
    await tick()
    assert.deepEqual(other.requests(), [])
    assert.equal(other.store.discussions().length, 0)
    await other.close()
    const last = start(t, { directory })
    await last.wait('discussion.completed')
    assert.deepEqual(
      last.requests().map((r) => r.delegated),
      [true, undefined],
    )
    await last.close()
    rmSync(directory, { recursive: true, force: true })
  },
)

test(
  'disabled automation, unavailable models and existing manual posts leave owner control intact',
  limits,
  async (t) => {
    const disabled = start(t, { enabled: false })
    await disabled.receive(message(1))
    await tick()
    assert.equal(
      disabled.events.some((e) => e.type === 'slack.delegation_requested'),
      false,
    )
    const offline = start(t, { available: false })
    await offline.receive(message(2))
    await offline.wait('slack.delegation_skipped')
    assert.equal(offline.requests()[0]?.status, 'pending')
    assert.deepEqual(offline.calls, [])
    const { agent, calls, store, receive, requests, wait } = start(t)
    await receive(message(3))
    const id = 'brief-' + requests()[0]!.id
    await agent.dispatch(
      'post',
      { type: 'discussion.create', id, title: 'Manual', body: 'My draft' },
      'web',
      'paired',
    )
    await wait('slack.delegation_skipped')
    assert.equal(store.read('discussion', id)?.body, 'My draft')
    assert.deepEqual(calls, [])
  },
)

test(
  'a missing specialist never redirects an explicit project to the channel project',
  limits,
  async (t) => {
    const { store, receive, wait, reads, calls } = start(t)
    store.commit('remove', { type: 'bot.deleted', id: 'fillx-engineer' })
    await receive(message(1, { text: 'Please investigate FillX chart failures.' }))
    await wait('discussion.completed')
    assert.deepEqual(reads, [])
    assert.deepEqual(
      calls.map((c) => c.bot?.id),
      ['planner', 'reviewer', 'piteser'],
    )
  },
)
