import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import { decisionWorker } from '../apps/web/server/decisions.ts'
import { workDetail } from '../apps/web/work-contract.ts'

const site = 'https://example.test'
const headers = {
  'content-type': 'application/json',
  'x-forwarded-proto': 'https',
  'x-piteser': 'messages',
  origin: site,
}
const create = () => ({
  commandId: randomUUID(),
  action: 'create',
  request: 'Private request',
  definition: {
    title: 'Review the navigation',
    objective: 'Make keyboard focus visible.',
    project: 'shop #12',
    owner: 'Private owner',
    priority: 'normal',
    acceptanceCriteria: ['A focus indicator is visible on each link.'],
  },
})
const post = (text: string, mentions: string[] = [], replyTo: number | null = null) => ({
  action: 'post',
  text,
  kind: 'question',
  replyTo,
  mentions,
})
const target = () => ({ id: 1, version: 1, commandId: randomUUID() })

type Turn = {
  model: string
  joined: string[]
  triggerId: number | null
  messages: { id: number; text: string; agentId: string | null }[]
}

async function fixture(t: TestContext, speak: (turn: Turn) => unknown, enabled = true) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-work-chat-'))
  const file = join(directory, 'projects.json')
  const roles = ['engineer', 'design', 'qa']
  await writeFile(
    file,
    JSON.stringify([
      {
        project: 'shop',
        focus: 'Retail',
        agents: roles,
        models: Object.fromEntries(roles.map((role) => [role, role + '-model'])),
        requireModelMatch: true,
      },
    ]),
  )
  const pairing = new Pairing({ origin: site, file: join(directory, 'pair.sqlite') })
  const cookie = cookieName + '=' + pairing.pair(pairing.issue())
  const turns: Turn[] = []
  const worker = decisionWorker(
    directory,
    {
      PITESER_WORK_PROJECTS_FILE: file,
      PITESER_WORK_AGENT_URL: 'https://models.example.test/v1/chat/completions',
      PITESER_WORK_DISCUSSION: enabled ? 'on' : 'off',
    },
    async (_url, options) => {
      assert.ok(typeof options?.body === 'string')
      const body = JSON.parse(options.body)
      assert.equal(body.tools, undefined)
      assert.equal(body.reasoning_effort, undefined)
      assert.doesNotMatch(options.body, /Private owner|Private request|eventId|senderId/)
      const context = JSON.parse(body.messages[1].content)
      const turn = { model: body.model, ...context }
      if (context.joined) turns.push(turn)
      const action = context.joined
        ? await speak(turn)
        : { action: body.model === 'qa-model' ? 'watch' : 'join', reason: 'Check keyboard focus.' }
      return Response.json({
        model: body.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(action) },
          },
        ],
      })
    },
  )
  t.after(async () => {
    worker.stop()
    pairing.close()
    await rm(directory, { recursive: true, force: true })
  })
  const app = messagesApi(directory, null, undefined, undefined, pairing, undefined, worker)
  const send = (route: string, body: unknown, auth: Record<string, string> = { cookie }) =>
    app.request(site + '/api/' + route, {
      method: 'POST',
      headers: { ...headers, ...auth },
      body: JSON.stringify(body),
    })
  async function detail() {
    const response = await app.request(site + '/api/work/1', { headers: { ...headers, cookie } })
    assert.equal(response.status, 200)
    return workDetail.parse(await response.json())
  }
  return { worker, send, detail, turns, directory }
}

test('a paired Work round waits for joins, supports directed replies and silence, and never launches a Run', async (t) => {
  const { worker, send, detail, turns } = await fixture(t, (turn) => {
    if (turn.messages.length === 0) return post('Which focus treatment should we test?', ['design'])
    if (turn.model === 'design-model')
      return { ...post('Check a visible outline.', [], turn.triggerId), kind: 'proposal' }
    return { action: 'silent' }
  })
  const cmd = create()
  assert.equal((await send('work', cmd)).status, 200)
  await worker.refresh()
  assert.deepEqual(
    turns.map((t) => t.model),
    ['engineer-model', 'design-model', 'engineer-model'],
  )
  for (const t of turns) assert.deepEqual(t.joined, ['engineer', 'design'])
  const first = await detail()
  assert.equal(first.discussion.enabled, true)
  assert.equal(first.discussion.pending, 0)
  assert.equal(first.discussion.failed, 0)
  assert.equal(first.discussion.allSilent, false)
  assert.deepEqual(
    first.discussion.messages.map((m) => [m.agentId, m.model, m.kind, m.replyTo]),
    [
      ['engineer', 'engineer-model', 'question', null],
      ['design', 'design-model', 'proposal', 1],
    ],
  )
  assert.equal(first.item.version, 1)
  assert.deepEqual(first.runs, {
    enabled: false,
    automatic: false,
    destination: null,
    baseCommit: null,
    model: null,
    items: [],
  })
  assert.equal((await send('work', cmd)).status, 200)
  await worker.refresh()
  assert.equal(turns.length, 3)

  const question = { ...target(), ...post('What about dark mode?', ['design'], 2) }
  assert.equal((await send('discussion', question, {})).status, 401)
  assert.equal(
    (await send('discussion', question, { origin: 'https://different.test' })).status,
    403,
  )
  assert.equal((await send('discussion', { ...question, agentId: 'engineer' })).status, 400)
  assert.equal((await send('discussion', question)).status, 200)
  await worker.refresh()
  assert.equal((await send('discussion', question)).status, 200)
  await worker.refresh()
  const d = await detail()
  assert.deepEqual(
    d.discussion.messages.slice(2).map((m) => [m.agentId, m.replyTo]),
    [
      [null, 2],
      ['design', 3],
    ],
  )
  assert.equal(turns[3]?.triggerId, 3)
  assert.equal(turns[3]?.model, 'design-model')
  assert.equal(turns[3]?.messages.at(-1)?.text, 'What about dark mode?')
  assert.equal(
    (await send('discussion', { ...target(), action: 'resolve', messageId: 3 })).status,
    200,
  )
  assert.ok((await detail()).discussion.messages[2]?.resolvedAt)
  assert.equal(
    (await send('discussion', { ...target(), action: 'reopen', messageId: 3 })).status,
    200,
  )
  assert.equal((await detail()).discussion.messages[2]?.resolvedAt, null)
  assert.equal(
    (await send('runs', { ...target(), action: 'start', agentId: 'engineer', task: 'Review.' }, {}))
      .status,
    401,
  )
})

test('a discuss command can recover failed turns without changing membership or accepting forged authors', async (t) => {
  let valid = false
  const { worker, send, detail } = await fixture(t, () =>
    valid ? { action: 'silent' } : { ...post('Untrusted'), agentId: 'design' },
  )
  await send('work', create())
  await worker.refresh()
  const first = await detail()
  assert.equal(first.discussion.failed, 2)
  assert.equal(first.discussion.allSilent, false)
  assert.deepEqual(first.discussion.messages, [])
  valid = true
  assert.equal((await send('discussion', { ...target(), action: 'discuss' })).status, 200)
  await worker.refresh()
  const next = await detail()
  assert.equal(next.discussion.failed, 0)
  assert.equal(next.discussion.allSilent, true)
  assert.deepEqual(next.agents, first.agents)
  assert.deepEqual(next.discussion.messages, [])
})

test('discussion delivery is opt-in and unavailable on the standalone dashboard', async (t) => {
  const { worker, send, detail, turns, directory } = await fixture(
    t,
    () => post('Unexpected'),
    false,
  )
  await send('work', create())
  await worker.refresh()
  const note = { ...target(), ...post('Human note') }
  assert.equal((await send('discussion', note)).status, 200)
  assert.equal((await send('discussion', { ...target(), action: 'discuss' })).status, 409)
  await worker.refresh()
  assert.equal(turns.length, 0)
  assert.equal((await detail()).discussion.enabled, false)
  assert.equal((await detail()).discussion.messages[0]?.text, 'Human note')
  const unpaired = messagesApi(directory, null, undefined, undefined, undefined, undefined, {
    ...worker,
    discussionEnabled: true,
  })
  const origin = 'http://127.0.0.1'
  for (const [route, status] of [
    ['discussion', 409],
    ['runs', 403],
  ] as const) {
    const result = await unpaired.request(origin + '/api/' + route, {
      method: 'POST',
      headers: { ...headers, origin },
      body: JSON.stringify({ ...target(), action: 'discuss' }),
    })
    assert.equal(result.status, status)
  }
})
