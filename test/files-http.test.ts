import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store, type Models } from '@piteser/agent'
import { readReply, runInput } from '@piteser/ag-ui'
import { attachmentLimits, type Attachment, type ChatContext } from '@piteser/core'
import { Scribe, type TelegramClient, type Message, type RoomInfo } from '@piteser/telegram'
import { ChannelFiles } from '../apps/bot/src/channels/files.ts'
import { listen } from '../apps/bot/src/http/web.ts'
import { Sessions } from '../apps/bot/src/http/sessions.ts'

const scope = { accountId: '87', roomId: '90' }
const room: RoomInfo = { id: '90', name: 'Private contact', type: 'private' }
const sample = 'Private content'
const bytes = Buffer.from(sample)
const file = { name: 'café.txt', size: bytes.length, type: 'text/plain' } as const
const sha256 = createHash('sha256').update(bytes).digest('hex')
const text = '  A caption  '
const message: Message = {
  id: '432',
  sender: 'Private contact',
  text,
  createdAt: 1000,
  outgoing: false,
  eligible: false,
  attachment: file,
}
const limits = { timeout: 6000 }

function multipart(target: object) {
  const body = new FormData()
  body.set('target', JSON.stringify(target))
  body.set('file', new Blob([bytes], { type: file.type }), file.name)
  return { method: 'POST', body }
}

async function fixture(t: TestContext, models?: Models) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-http-files-'))
  await writeFile(join(directory, 'index.html'), 'fixture')
  const agent = new Agent(
    new Store(':memory:'),
    models ?? {
      providers: () => [],
      generate: () => assert.fail('Private attachments must never be model inputs'),
    },
    { connections: [], lookup: async () => assert.fail('No external services') },
  )
  const sessions = new Sessions(agent.store)
  const cookie = () => sessions.pair(sessions.issue(), false).split(';')[0]!
  const owner = cookie(),
    other = cookie()
  let time = 10000000
  const transfers: unknown[][] = []
  const downloads: unknown[][] = []
  const client: TelegramClient = {
    account: async () => ({ id: scope.accountId, name: 'Recipient owner' }),
    rooms: async () => ({ rooms: [room], more: false }),
    room: async () => room,
    history: async () => ({ messages: [message] }),
    message: async () => message,
    view: async () => assert.fail('Attachment download never sends a receipt'),
    download: async (...target) => {
      downloads.push(target)
      return bytes
    },
    send: async (...args) => {
      transfers.push(args)
      return { status: 'sent' }
    },
    close: async () => {},
  }
  const scribe = new Scribe(client, { directory: ':memory:', key: 'synthetic', now: () => time })
  const channels = new ChannelFiles(':memory:', () => time)
  channels.bind({
    source: 'slack',
    account: ['TTEST', 'ATEST', 'UOWNER'],
    read: true,
    send: true,
    download: async () => bytes,
    upload: async (...args) => {
      transfers.push(args)
      return 'sent'
    },
  })
  channels.observe('slack', ['DDM', '10.001'], 'event', [{ ...file, ref: 'internal-channel-ref' }])
  const server = await listen(agent, { directory, port: 0, channelFiles: channels, scribe })
  t.after(async () => {
    await server.stop()
    await agent.close()
    await rm(directory, { recursive: true, force: true })
  })
  const call = async (
    path: string,
    init: RequestInit = {},
    cookie = owner,
    origin = server.origin,
  ) =>
    fetch(server.origin + '/api/' + path, {
      ...init,
      headers: { cookie, origin, ...Object.fromEntries(new Headers(init.headers)) },
      signal: AbortSignal.timeout(5000),
    })
  const post = (path: string, data: object, cookie = owner) =>
    call(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      },
      cookie,
    )
  const access = (approve: boolean, cookie = owner) =>
    post('telegram/access', { ...scope, approve }, cookie)
  const allow = async () => {
    assert.equal((await call('telegram')).status, 200)
    assert.equal((await access(true)).status, 200)
  }
  const prepare = async (target: object = scope) => {
    const response = await call('telegram/file-draft', multipart({ ...target, text }))
    assert.equal(response.status, 200)
    return (await response.json()) as {
      revision: string
      file: object
      replyTo?: Message
      text: string
    }
  }
  const decide = (revision: string, approve = true, cookie = owner) =>
    post('telegram/decide', { ...scope, approve, revision }, cookie)
  return {
    call,
    post,
    owner,
    other,
    channels,
    agent,
    transfers,
    downloads,
    client,
    allow,
    prepare,
    decide,
    access,
    expire: () => (time += 300001),
  }
}

test(
  'uploads and downloads require pairing, origin and matching owner until a file is committed',
  limits,
  async (t) => {
    const { call, post, other, owner, agent } = await fixture(t)
    const upload = {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type },
      body: bytes,
    }
    assert.equal((await call('attachments', upload, '')).status, 401)
    assert.equal((await call('attachments', upload, owner, 'https://other.invalid')).status, 403)
    assert.equal(
      (
        await call('attachments', {
          ...upload,
          headers: { ...upload.headers, 'x-file-name': '%xx' },
        })
      ).status,
      400,
    )
    assert.equal(
      (await call('attachments', { ...upload, body: Buffer.alloc(attachmentLimits.text + 1) }))
        .status,
      413,
    )
    assert.equal(
      (await call('attachments', { ...upload, body: Buffer.from([0, 255]) })).status,
      415,
    )
    const response = await call('attachments', upload)
    assert.equal(response.status, 200)
    const saved = (await response.json()) as Attachment
    assert.deepEqual(saved, { ...file, id: saved.id })
    const path = 'attachments/' + saved.id
    assert.equal((await call(path, {}, other)).status, 404)
    assert.equal((await call(path, { method: 'DELETE' }, other)).status, 404)
    assert.equal((await call(path + '?inline=1')).status, 415)
    const download = await call(path)
    assert.equal(download.headers.get('content-type'), file.type)
    assert.match(
      download.headers.get('content-disposition') ?? '',
      /^attachment; filename\*=UTF-8''caf%C3%A9.txt$/,
    )
    assert.equal(download.headers.get('cache-control'), 'no-store')
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(await download.text(), sample)
    const command = {
      type: 'discussion.create',
      id: randomUUID(),
      title: 'Sample',
      body: 'Body',
      attachmentIds: [saved.id],
    }
    assert.equal((await post('commands', { requestId: randomUUID(), command }, other)).status, 404)
    assert.equal((await post('commands', { requestId: randomUUID(), command })).status, 200)
    assert.equal((await call(path, { method: 'DELETE' })).status, 404)
    assert.equal(await (await call(path, {}, other)).text(), sample)
    const id = agent.store.list('discussion')[0]!.id
    await post('commands', { requestId: randomUUID(), command: { type: 'discussion.delete', id } })
    assert.equal((await call(path)).status, 404)
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    const pending = (await (
      await call('attachments', {
        method: 'POST',
        headers: { 'x-file-name': 'tiny.png', 'content-type': 'image/png' },
        body: image,
      })
    ).json()) as Attachment
    const inline = await call('attachments/' + pending.id + '?inline=1')
    assert.equal(inline.status, 200)
    assert.match(inline.headers.get('content-disposition') ?? '', /^inline;/)
    assert.equal((await call('attachments/' + pending.id, { method: 'DELETE' })).status, 200)
    assert.equal((await call('attachments/' + pending.id)).status, 404)
    assert.equal((await call('attachments', upload)).status, 200)
    assert.equal((await call('session', { method: 'DELETE' })).status, 200)
    assert.equal(agent.store.db.prepare('SELECT count(*) AS n FROM files').get()?.n, 0)
  },
)

test(
  'channel files stay in their own paired inbox and use one exact paired review per upload',
  limits,
  async (t) => {
    const { call, post, other, owner, channels, transfers, agent } = await fixture(t)
    assert.equal((await call('channel-files', {}, '')).status, 401)
    assert.equal((await call('channel-files', {}, owner, 'https://other.invalid')).status, 403)
    const inbox = await call('channel-files')
    assert.doesNotMatch(await inbox.text(), /internal-channel-ref|Private content|caption/)
    const room = channels.list().conversations[0]!
    const id = room.id
    const ref = room.files[0]!.id
    assert.equal(await (await call('channel-files/' + ref)).text(), sample)
    assert.equal((await call('attachments/' + ref)).status, 404)
    const malformed = multipart({ id, text })
    malformed.body.append('target', '{}')
    assert.equal((await call('channel-files/draft', malformed)).status, 400)
    const response = await call('channel-files/draft', multipart({ id, text }))
    assert.equal(response.status, 200)
    const review = (await response.json()) as {
      file: object
      revision: string
      recipient: string
      thread: string
    }
    assert.deepEqual(review.file, { ...file, sha256 })
    assert.equal(review.recipient, room.recipient)
    assert.equal(review.thread, room.thread)
    const decision = { id, revision: review.revision, approve: true }
    assert.equal((await post('channel-files/decide', decision, other)).status, 409)
    assert.equal((await post('channel-files/decide', { ...decision, text: 'altered' })).status, 400)
    assert.deepEqual(transfers, [])
    assert.deepEqual(await (await post('channel-files/decide', decision)).json(), {
      status: 'sent',
    })
    assert.equal(transfers.length, 1)
    assert.equal(transfers[0]?.[2], text)
    assert.equal(agent.store.revision, 0)
    assert.doesNotMatch(
      await (await call('state')).text(),
      /café.txt|Private content|internal-channel-ref/,
    )
  },
)

test(
  'Scribe downloads require approved visible messages, deny stale reads and keep bytes off the shared store',
  limits,
  async (t) => {
    const { call, post, other, client, access, downloads, agent } = await fixture(t)
    const get = (cookie?: string) =>
      post('telegram/file', { ...scope, messageId: message.id }, cookie)
    await call('telegram')
    await call('telegram', {}, other)
    assert.equal((await get()).status, 403)
    await access(true)
    assert.equal((await get()).status, 403)
    assert.equal((await post('telegram/messages', scope)).status, 200)
    assert.equal((await get(other)).status, 403)
    assert.equal((await post('telegram/file', { ...scope, messageId: '99' })).status, 403)
    assert.deepEqual(downloads, [])
    const response = await get()
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), sample)
    assert.deepEqual(downloads, [[room.id, message.id]])
    const arrived = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<Buffer>()
    client.download = async () => {
      arrived.resolve()
      return waiting.promise
    }
    const pending = get()
    await arrived.promise
    await access(false, other)
    await access(true, other)
    waiting.resolve(bytes)
    const stale = await pending
    assert.equal(stale.status, 403)
    assert.doesNotMatch(await stale.text(), /Private content|café/)
    assert.equal(agent.store.db.prepare('SELECT count(*) AS n FROM files').get()?.n, 0)
    assert.equal(agent.store.revision, 0)
  },
)

test(
  'Scribe file previews pin file bytes, caption, paired device, grant and reply target without creating a general upload',
  limits,
  async (t) => {
    const { call, post, other, client, allow, prepare, decide, access, expire, transfers, agent } =
      await fixture(t)
    const send = () => call('telegram/file-draft', multipart({ ...scope, text }))
    assert.equal((await send()).status, 403)
    await allow()
    await call('telegram', {}, other)
    assert.equal(
      (await call('telegram/file-draft', multipart({ ...scope, text: 'x'.repeat(1025) }))).status,
      400,
    )
    assert.equal(
      (
        await post('telegram/file-draft', {
          ...scope,
          text,
          file: { name: file.name, type: file.type, id: randomUUID() },
        })
      ).status,
      415,
    )
    const expired = await prepare()
    expire()
    assert.equal((await decide(expired.revision)).status, 409)
    const denied = await prepare()
    assert.deepEqual(await (await decide(denied.revision, false)).json(), { status: 'denied' })
    const revoked = await prepare()
    await access(false, other)
    await access(true, other)
    assert.equal((await decide(revoked.revision)).status, 409)
    await post('telegram/messages', scope)
    const target = { ...scope, replyTo: message.id }
    const changed = await prepare(target)
    client.message = async () => ({ ...message, editedAt: 60 })
    assert.equal((await decide(changed.revision)).status, 409)
    client.message = async () => message
    const preview = await prepare(target)
    assert.deepEqual(preview.file, { ...file, sha256 })
    assert.deepEqual(preview.replyTo, message)
    assert.equal(preview.text, text)
    assert.equal((await decide(preview.revision, true, other)).status, 409)
    assert.deepEqual(transfers, [])
    assert.deepEqual(await (await decide(preview.revision)).json(), { status: 'sent' })
    assert.equal((await decide(preview.revision)).status, 409)
    assert.deepEqual(transfers, [
      [
        room.id,
        text,
        message.id,
        { name: file.name, type: file.type, bytes: Uint8Array.from(bytes) },
      ],
    ])
    assert.equal(agent.store.db.prepare('SELECT count(*) AS n FROM files').get()?.n, 0)
    assert.equal(agent.store.revision, 0)
  },
)

test('an interrupted or failed Scribe file send never triggers re-delivery', limits, async (t) => {
  const { allow, prepare, client, decide } = await fixture(t)
  await allow()
  for (const outcome of ['failed', 'unknown'] as const) {
    let calls = 0
    client.send = async () => {
      calls++
      if (outcome === 'unknown') throw new Error('private provider URL')
      return { status: 'failed' }
    }
    const preview = await prepare()
    assert.deepEqual(await (await decide(preview.revision)).json(), { status: outcome })
    const retry = await decide(preview.revision)
    if (outcome === 'unknown') assert.deepEqual(await retry.json(), { status: 'unknown' })
    else assert.equal(retry.status, 409)
    assert.equal(calls, 1)
  }
})

test(
  'AG-UI accepts only an intact upload from the paired sender and a different model receives text history alone',
  limits,
  async (t) => {
    const runs: ChatContext[] = []
    const { call, post, owner, other, channels, agent } = await fixture(t, {
      providers: () => [
        {
          id: 'cod',
          label: 'Fixture',
          available: true,
          defaultModel: 'reader',
          models: ['reader', 'text-only'],
          attachmentTypes: { reader: ['text/plain'] },
        },
      ],
      async *generate(context) {
        runs.push(context)
        yield 'A quoted line.'
      },
    })
    const upload = () =>
      call('attachments', {
        method: 'POST',
        headers: { 'x-file-name': 'report.txt', 'content-type': 'text/plain' },
        body: 'Only selected text',
      })
    const saved = (await (await upload()).json()) as Attachment
    const selected = {
      threadId: randomUUID(),
      runId: randomUUID(),
      provider: 'cod' as const,
      model: 'reader',
      prompt: '',
      attachmentIds: [saved.id],
    }
    const run = async (input: Parameters<typeof runInput>[0], session = owner) => {
      const response = await post('agent', runInput(input), session)
      let answer = ''
      await readReply(response, (delta) => (answer += delta))
      return answer
    }
    await assert.rejects(run(selected, other), /File not found/)
    const channelId = channels.list().conversations[0]!.files[0]!.id
    await assert.rejects(run({ ...selected, attachmentIds: [channelId] }), /File not found/)
    await assert.rejects(
      run({ ...selected, attachmentIds: [saved.id, randomUUID()] }),
      /File not found/,
    )
    await assert.rejects(run({ ...selected, model: 'text-only' }), /supports all selected files/)
    assert.equal(runs.length, 0)
    assert.equal(agent.store.read('thread', selected.threadId), undefined)
    assert.equal(await run(selected), 'A quoted line.')
    await assert.rejects(run(selected), /Already processed/)
    assert.equal(runs.length, 1)
    assert.equal(Buffer.from(runs[0]!.attachments![0]!.bytes).toString(), 'Only selected text')
    await run({
      threadId: selected.threadId,
      runId: randomUUID(),
      provider: 'cod',
      model: 'text-only',
      prompt: 'Continue',
    })
    assert.deepEqual(runs[1]!.history, [{ prompt: '', reply: 'A quoted line.' }])
    assert.equal(runs[1]!.attachments, undefined)
    assert.doesNotMatch(
      JSON.stringify(runs[1]),
      /Only selected text|notes.txt|Private contact|internal-channel-ref/,
    )
  },
)
