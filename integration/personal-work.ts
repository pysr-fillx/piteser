import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  Scribe,
  type Draft,
  type Message,
  type RoomInfo,
  type Rules,
  type TelegramClient,
} from '@piteser/telegram/personal'
import { defaults, matchRule } from '../packages/telegram/src/personal/rules.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { requestDetail, requestList, workDetail, workList } from '../apps/web/work-contract.ts'

const account = { id: '123450987', name: 'Secret account name' }
const room: RoomInfo = { id: '981234567', name: 'Secret room name', type: 'private' }
const scope = { accountId: account.id, roomId: room.id }
const now = 1750000000000
const headers = {
  origin: 'http://127.0.0.1',
  'content-type': 'application/json',
  'x-piteser': 'messages',
}
const base = headers.origin + '/api/'
const root: Message = {
  id: '739124681',
  sender: 'Secret sender name',
  text: 'Can you investigate the secret launch?',
  incoming: { mentioned: false },
  createdAt: now + 1000,
  outgoing: false,
  contextEligible: true,
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-work-personal-'))
  const messages = new Map([[root.id, root]])
  const reads: string[] = []
  let viewCount = 0
  let sendCount = 0
  const client: TelegramClient = {
    async account() {
      return account
    },
    async rooms() {
      return { rooms: [room, { ...room, id: '53123' }], more: false }
    },
    async room(id) {
      return id === room.id ? room : undefined
    },
    async history() {
      return { messages: [...messages.values()] }
    },
    async message(_, id) {
      reads.push(id)
      return messages.get(id)
    },
    async view() {
      viewCount++
    },
    async send() {
      sendCount++
      return { status: 'sent' }
    },
    async close() {},
  }
  function open() {
    const scribe = new Scribe(client, {
      directory: join(dir, 'scribe'),
      key: 'sample-key',
      now: () => now,
    })
    const app = messagesApi(dir, {}, undefined, undefined, undefined, scribe)
    async function get(path: string) {
      const response = await app.request(base + path, { headers })
      assert.equal(response.status, 200)
      return response.json()
    }
    const post = (path: string, input: object) =>
      app.request(base + path, { headers, method: 'POST', body: JSON.stringify(input) })
    const call = (op: string, input: object = {}) =>
      post('telegram-personal/' + op, { ...scope, ...input })
    async function ok(op: string, input: object = {}) {
      const res = await call(op, input)
      assert.equal(res.status, 200, op)
      return res.json()
    }
    async function grant() {
      await get('telegram-personal')
      const result = (await ok('access', { approve: true })) as { room: Draft['room'] }
      return result.room
    }
    async function configure(current: Draft['room'], change: Partial<Rules>) {
      const result = (await ok('rules', {
        accessVersion: current.accessVersion,
        rules: { ...current.rules, ...change },
      })) as { room: Draft['room'] }
      return result.room
    }
    const arrive = async (message: Message = root) => {
      messages.set(message.id, message)
      await scribe.receive(account.id, room.id, message.id)
    }
    return {
      scribe,
      get,
      post,
      call,
      ok,
      grant,
      configure,
      arrive,
      requests: async () => requestList.parse(await get('requests')),
      work: async () => workList.parse(await get('work')),
      resolve: (key: string) => post('telegram-personal/source', { key }),
    }
  }
  let service = open()
  t.after(async () => {
    await service.scribe.close()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    ...service,
    dir,
    messages,
    client,
    reads,
    counts: () => [viewCount, sendCount],
    restart: async () => {
      await service.scribe.close()
      service = open()
      return service
    },
  }
}

test('new approved requests reach Work once, stay private, and lose their source on revocation', async (t) => {
  const f = await fixture(t)
  const first = await f.grant()
  assert.equal(first.rules.mode, 'off')
  await f.arrive()
  assert.deepEqual(f.reads, [])
  await f.configure(first, { mode: 'propose' })
  await f.scribe.receive(account.id, '53123', root.id)
  await f.scribe.receive('31', room.id, root.id)
  assert.deepEqual(f.reads, [])
  await f.arrive({ ...root, id: '11', createdAt: now - 10000 })
  await f.arrive({ ...root, id: '12', text: 'See you Monday!' })
  await f.arrive({ ...root, id: '13', editedAt: now + 1 })
  await f.arrive({ ...root, id: '14', outgoing: true })
  const unsupported = { ...root, id: '15' }
  delete unsupported.incoming
  await f.arrive(unsupported)
  assert.equal((await f.requests()).counts.all, 0)
  await Promise.all([f.arrive(), f.arrive()])
  const list = await f.requests()
  assert.equal(list.counts.all, 1)
  assert.equal(list.counts.proposed, 1)
  assert.equal((await f.work()).counts.all, 0)
  const request = list.rows[0]!
  const key = request.eventRef.eventId
  assert.match(key, /^[a-f0-9]{64}$/)
  assert.match(request.description, /direct request/)
  const source = await f.resolve(key)
  assert.equal(source.headers.get('cache-control'), 'no-store')
  assert.match(await source.text(), /secret launch/)
  assert.deepEqual(f.counts(), [0, 0])
  for (const path of ['telegram', 'all', 'telegram?group=conversation', 'telegram?group=content']) {
    const data = (await f.get(path)) as { messages: unknown[] }
    assert.deepEqual(data.messages, [])
  }
  const next = await f.restart()
  const grant = await next.grant()
  assert.equal(grant.rules.mode, 'propose')
  await next.arrive()
  assert.equal((await next.requests()).counts.all, 1)
  assert.equal((await next.resolve(key)).status, 200)
  for (const path of ['events.sqlite', 'scribe/permissions.sqlite']) {
    const bytes = await readFile(join(f.dir, path))
    for (const value of [
      account.name,
      account.id,
      room.name,
      room.id,
      root.id,
      root.sender,
      root.text,
    ])
      assert(!bytes.includes(value), path + ' persisted personal data')
  }
  assert.equal(
    (
      await next.post('requests', {
        commandId: randomUUID(),
        action: 'transition',
        id: request.id,
        version: 1,
        status: 'declined',
      })
    ).status,
    200,
  )
  await next.arrive()
  assert.equal((await next.requests()).counts.declined, 1)
  await next.ok('access', { approve: false })
  assert.equal((await next.resolve(key)).status, 403)
  const renewed = await next.grant()
  assert.equal(renewed.rules.mode, 'off')
  assert.equal((await next.resolve(key)).status, 403)
  assert.equal(
    (await next.call('rules', { accessVersion: grant.accessVersion, rules: grant.rules })).status,
    403,
  )
})

test('trusted assignment is local and threaded replies update the existing open work exactly once', async (t) => {
  const f = await fixture(t)
  const grant = await f.configure(await f.grant(), { mode: 'assign', owner: 'Investigator' })
  const reply = {
    ...root,
    id: '200',
    text: 'The weekend incident too.',
    incoming: { mentioned: false, replyTo: root.id },
  }
  const follow = { ...reply, id: '201', incoming: { mentioned: true, replyTo: reply.id } }
  await Promise.all([
    f.arrive({ ...root, text: '/work review this' }),
    f.arrive(reply),
    f.arrive(follow),
    f.arrive(reply),
  ])
  const requests = await f.requests()
  assert.equal(requests.counts.accepted, 1)
  assert.equal(requests.counts.all, 1)
  const request = requestDetail.parse(await f.get('requests/1'))
  assert.equal(request.history.filter((row) => row.note.startsWith('New reply')).length, 2)
  const detail = workDetail.parse(await f.get('work/1'))
  assert.equal(detail.item.definition.owner, 'Investigator')
  assert.equal(detail.item.version, 3)
  assert.equal(detail.requests.length, 1)
  assert.doesNotMatch(JSON.stringify(detail), /weekend|Secret|review this/)
  assert.match(await (await f.resolve(request.item.eventRef.eventId)).text(), /weekend/)
  assert.deepEqual(f.counts(), [0, 0])
  assert.equal(
    (
      await f.post('work', {
        action: 'transition',
        commandId: randomUUID(),
        id: 1,
        version: 3,
        state: { status: 'completed', summary: 'Resolved', evidence: 'Checked' },
      })
    ).status,
    200,
  )
  await f.arrive({ ...reply, id: '202' })
  assert.equal(workDetail.parse(await f.get('work/1')).item.version, 4)
  await f.configure(grant, { mode: 'off' })
  await f.arrive({ ...root, id: '203' })
  assert.equal((await f.work()).counts.all, 1)
})

test('manual work requires a displayed unchanged message and disabled tools invalidate pending sends', async (t) => {
  const f = await fixture(t)
  const { accessVersion } = await f.grant()
  const input = { accessVersion, messageId: root.id }
  assert.equal((await f.call('work', input)).status, 403)
  await f.ok('messages', { accessVersion })
  f.messages.set(root.id, { ...root, text: 'Changed' })
  assert.equal((await f.call('work', input)).status, 409)
  f.messages.set(root.id, root)
  assert.deepEqual(await f.ok('work', input), { requestId: 1, workId: 1 })
  assert.deepEqual(await f.ok('work', input), { requestId: 1, workId: 1 })
  assert.equal((await f.work()).counts.all, 1)
  const draft = (await f.ok('draft', { text: 'Do not send' })) as Draft
  const settings = await f.configure(draft.room, { write: false, context: false })
  assert.equal((await f.call('decide', { approve: true, revision: draft.revision })).status, 403)
  assert.equal((await f.call('draft', { text: 'Do not send' })).status, 403)
  assert.equal((await f.call('messages', { accessVersion })).status, 403)
  assert.doesNotMatch(JSON.stringify(await f.ok('messages')), /contextVersion/)
  for (const task of ['ask', 'draft']) {
    assert.equal(
      (
        await f.call('agent', {
          accessVersion: settings.accessVersion,
          provider: 'cod',
          messages: [],
          prompt: 'Question',
          task,
          consent: false,
        })
      ).status,
      403,
    )
  }
  assert.deepEqual(f.counts(), [0, 0])
})

test('an in-flight delivery cannot cross a rule change or a revoke and re-grant', async (t) => {
  const f = await fixture(t)
  let grant = await f.configure(await f.grant(), { mode: 'propose' })
  for (const revoke of [false, true]) {
    const entered = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    f.client.message = async () => {
      entered.resolve()
      await proceed.promise
      return root
    }
    const pending = f.arrive()
    await entered.promise
    if (revoke) {
      await f.ok('access', { approve: false })
      grant = await f.grant()
    }
    grant = await f.configure(grant, { mode: 'propose', mentions: false })
    proceed.resolve()
    await pending
    assert.equal((await f.requests()).counts.all, 0)
  }
})

test('group mentions, explicit commands and direct requests can be enabled independently', () => {
  const group: RoomInfo = { ...room, type: 'group' }
  const policy: Rules = { ...defaults, mode: 'propose' }
  const mention = { ...root, incoming: { mentioned: true } }
  assert.equal(matchRule(group, root, policy), undefined)
  assert.equal(matchRule(group, mention, policy), 'mention')
  assert.equal(matchRule(group, mention, { ...policy, mentions: false }), 'request')
  assert.equal(
    matchRule(group, mention, { ...policy, mentions: false, requests: false }),
    undefined,
  )
  assert.equal(matchRule(group, { ...root, text: '/work review it' }, policy), 'command')
  assert.equal(
    matchRule(group, { ...root, text: '/work review it' }, { ...policy, commands: false }),
    undefined,
  )
  assert.equal(matchRule(group, { ...root, text: '/work' }, policy), undefined)
  assert.equal(matchRule(room, { ...root, text: 'ช่วยตรวจสอบสถานะให้หน่อย' }, policy), 'request')
  assert.equal(
    matchRule({ ...room, type: 'saved' }, { ...root, text: '/work check', outgoing: true }, policy),
    'command',
  )
  assert.equal(
    matchRule(group, { ...root, text: '/work check', outgoing: true }, policy),
    undefined,
  )
})
