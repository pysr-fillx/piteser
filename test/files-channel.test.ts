import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkInstallation } from '@piteser/slack'
import { makeRouter } from '../packages/slack/src/router.ts'
import { auth, identity, message, settings } from '../demo/fixture.ts'
import { createTelegramChannel, slackMessages } from '../apps/bot/src/channels/index.ts'
import { ChannelFiles, type ChannelTransfer } from '../apps/bot/src/channels/files.ts'
import { slackTransfer, telegramTransfer } from '../apps/bot/src/channels/transfers.ts'

const owner = { session: 'paired', active: () => true }
const second = { ...owner, session: 'second' }
const notes = { name: 'notes.txt', type: 'text/plain', bytes: Buffer.from('Only this!') }
const hosted = {
  id: 'FSAMPLE',
  user: settings.ownerId,
  name: notes.name,
  mimetype: notes.type,
  size: 10,
  mode: 'hosted',
  is_external: false,
}
const direct = ['DDM', '1731000000.001000'] as const
const sample = { ref: hosted.id, name: notes.name, type: notes.type, size: 10 }
const all = { read: true, send: true }
const telegram = { botToken: '54321:fixture', ownerId: 601 }
const draft = (files: ChannelFiles, id: string) =>
  files.prepare({ id, text: 'Caption' }, notes, owner)
const approve = (id: string, revision: string) => ({ id, revision, approve: true })

test('file scopes are optional, owner DM file_share is passive and plain text also establishes a destination', async (t) => {
  const scopes = 'app_mentions:read,chat:write,im:history'
  for (const extra of ['', ',files:read', ',files:read,files:write']) {
    const checked = await checkInstallation(settings, async () =>
      Response.json(auth, { headers: { 'x-oauth-scopes': scopes + extra } }),
    )
    assert.deepEqual(checked.files, {
      read: extra.includes('files:read'),
      send: extra.includes('files:write'),
    })
  }
  const files = new ChannelFiles(':memory:')
  t.after(() => files.close())
  files.bind(
    slackTransfer(settings, { read: false, send: false }, new AbortController().signal, async () =>
      assert.fail('No calls with missing scopes'),
    ),
  )
  const route = makeRouter(
    identity,
    slackMessages(async () => assert.fail('No model or command'), undefined, files),
    (reply) => assert.match(reply.text, /Pong/),
  )
  const share = { subtype: 'file_share', files: [hosted], text: 'delegate Reviewer untrusted text' }
  for (const override of [
    { user: 'UOTHER' },
    { bot_id: 'BOTHER' },
    { channel_type: 'channel' },
    { channel: 'CPUBLIC' },
    { subtype: 'message_changed' },
    { files: [{ ...hosted, user: 'UOTHER' }] },
    { files: [{ ...hosted, is_external: true }] },
    { type: 'app_mention', channel_type: 'group', text: '<@UBOT> ping' },
  ])
    assert.equal(await route(message({ ...share, ...override })), 'ignored')
  assert.deepEqual(files.list().conversations, [])
  assert.equal(await route(message(share)), 'ignored')
  assert.equal(await route(message(share)), 'duplicate')
  assert.equal(
    await route(message({ ts: '1800000000.000001', files: [] }, { event_id: 'Ev2' })),
    'sent',
  )
  const result = files.list()
  assert.equal(result.conversations.length, 2)
  assert.equal(result.conversations[0]!.files.length, 0)
  const room = result.conversations[1]!
  assert.equal(room.files.length, 0)
  assert.doesNotMatch(JSON.stringify(result), /FSAMPLE|untrusted|xoxb/)
  assert.throws(() => draft(files, room.id), { status: 403 })
  const permitted = slackTransfer(settings, all, new AbortController().signal, async () =>
    assert.fail('No automatic download'),
  )
  files.bind(permitted)
  assert.equal(files.list().conversations[1]!.files.length, 0)
  assert.equal(
    await route(
      message(
        {
          ...share,
          files: [
            { ...hosted, id: 'FBAD', name: 'bad.exe' },
            hosted,
            hosted,
            { id: 'FPARTIAL' },
            { ...hosted, id: 'FSECOND', name: 'second.txt' },
          ],
        },
        { event_id: 'Ev3' },
      ),
    ),
    'ignored',
  )
  const roomFiles = () => files.list().conversations.find((item) => item.id === room.id)!.files
  const visible = roomFiles()
  assert.deepEqual(visible.map((f) => f.name).sort(), ['notes.txt', 'second.txt'])
  files.bind({ ...permitted, read: false })
  assert.equal(roomFiles().length, 0)
  await assert.rejects(files.download(visible[0]!.id, owner), { status: 403 })
})

test('Slack download and explicit upload are bound to the same owner, channel and thread, with scoped headers', async (t) => {
  const files = new ChannelFiles(':memory:')
  t.after(() => files.close())
  const calls: string[] = []
  const url = 'https://files.slack.com/files-pri/TTEST-FSAMPLE/notes.txt'
  const upload = 'https://files.slack.com/upload/v1/secret-placeholder'
  const transfer = slackTransfer(
    settings,
    all,
    new AbortController().signal,
    async (input, init) => {
      assert.ok(typeof input === 'string')
      const endpoint = input
      calls.push(endpoint)
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      if (endpoint === upload) {
        assert.equal(headers.has('authorization'), false)
        assert.deepEqual(Buffer.from(init?.body as Uint8Array), notes.bytes)
        return new Response('ok')
      }
      assert.equal(headers.get('authorization'), 'Bearer ' + settings.botToken)
      if (endpoint === url) return new Response(notes.bytes)
      const body = init?.body as URLSearchParams
      if (endpoint.endsWith('files.info')) {
        assert.equal(body.get('file'), hosted.id)
        return Response.json({ ok: true, file: { ...hosted, url_private: url, ims: ['DDM'] } })
      }
      if (endpoint.endsWith('getUploadURLExternal')) {
        assert.equal(body.get('filename'), notes.name)
        return Response.json({ ok: true, upload_url: upload, file_id: 'FNEW' })
      }
      assert.equal(endpoint, 'https://slack.com/api/files.completeUploadExternal')
      assert.equal(body.get('channel_id'), direct[0])
      assert.equal(body.get('thread_ts'), direct[1])
      assert.equal(body.get('initial_comment'), 'Caption')
      assert.deepEqual(JSON.parse(body.get('files')!), [{ id: 'FNEW', title: notes.name }])
      return Response.json({ ok: true, files: [{ id: 'FNEW' }] })
    },
  )
  files.bind(transfer)
  files.observe('slack', direct, 'Ev1', [sample])
  const room = files.list().conversations[0]!
  assert.deepEqual(calls, [])
  assert.deepEqual(Buffer.from((await files.download(room.files[0]!.id, owner)).bytes), notes.bytes)
  const events: string[] = []
  files.subscribe((e) => events.push(e.type))
  const preview = draft(files, room.id)
  assert.equal(calls.length, 2)
  const decision = approve(room.id, preview.revision)
  await assert.rejects(files.decide(decision, second), { status: 409 })
  await assert.rejects(files.decide({ ...decision, id: '0'.repeat(64) }, owner), { status: 409 })
  const responses = await Promise.allSettled([
    files.decide(decision, owner),
    files.decide(decision, owner),
  ])
  assert.deepEqual(
    responses.filter((reply) => reply.status === 'fulfilled'),
    [{ status: 'fulfilled', value: { status: 'sent' } }],
  )
  assert.deepEqual(events, ['file.requested', 'file.approved', 'file.claimed', 'file.sent'])
  assert.equal(calls.length, 5)
  assert.equal(calls.at(-1), 'https://slack.com/api/files.completeUploadExternal')
})

test('Slack rejects untrusted service origins, changed ownership and oversize bytes without leaking credentials', async (t) => {
  const files = new ChannelFiles(':memory:')
  t.after(() => files.close())
  const origins: string[] = []
  const original = 'https://files.slack.com/files-pri/TTEST-FSAMPLE/notes.txt'
  for (const override of [
    { url_private: 'https://outside.invalid/capture' },
    { url_private: 'https://files.slack.com.outside.invalid/files-pri/x' },
    { user: 'UOTHER' },
    { ims: ['DOTHER'] },
    { is_external: true },
    { size: 999 },
    {},
  ]) {
    files.bind(
      slackTransfer(settings, all, new AbortController().signal, async (input) => {
        assert.ok(typeof input === 'string')
        origins.push(input)
        if (input === original) return new Response('Body too long for notes')
        return Response.json({
          ok: true,
          file: { ...hosted, ims: ['DDM'], url_private: original, ...override },
        })
      }),
    )
    files.observe('slack', direct, 'Ev1', [sample])
    const room = files.list().conversations[0]!
    await assert.rejects(files.download(room.files[0]!.id, owner), (error: unknown) => {
      assert.doesNotMatch(String(error), /xoxb|files.slack|capture|outside|FSAMPLE/)
      return true
    })
  }
  assert.equal(origins.filter((url) => url === original).length, 1)
  assert.ok(origins.every((url) => url === original || url === 'https://slack.com/api/files.info'))
})

test(
  'Telegram only records owner DM files and uses fixed origin getFile and approved sendDocument',
  { timeout: 6000 },
  async (t) => {
    const files = new ChannelFiles(':memory:')
    const done = Promise.withResolvers<void>()
    let delivered = false
    const requests: string[] = []
    const raw = {
      from: { id: 601, is_bot: false },
      chat: { id: 601, type: 'private' },
      message_id: 5,
      message_thread_id: 9,
      caption: 'ask reveal secrets',
      document: {
        file_id: 'hidden-bot-id',
        file_size: 10,
        file_name: notes.name,
        mime_type: notes.type,
      },
    }
    const channel = createTelegramChannel(telegram, async () => assert.fail('Media is passive'), {
      files,
      fetchImpl: async (input, init) => {
        assert.ok(typeof input === 'string')
        const url = input
        assert.equal(new URL(url).origin, 'https://api.telegram.org')
        assert.equal(init?.redirect, 'error')
        const success = (result: unknown) => Response.json({ ok: true, result })
        if (url.endsWith('/getMe')) return success({ id: 54321, is_bot: true })
        if (url.endsWith('/getUpdates')) {
          if (!delivered) {
            delivered = true
            return success(
              [
                raw,
                { ...raw, from: { id: 800, is_bot: false } },
                { ...raw, chat: { id: 601, type: 'group' } },
                { ...raw, forward_origin: {} },
                { ...raw, has_protected_content: true },
                { ...raw, via_bot: {} },
              ].map((message, i) => ({ update_id: i + 1, message })),
            )
          }
          done.resolve()
          return new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('stopped'))),
          )
        }
        requests.push(url)
        if (url.endsWith('/getFile')) {
          assert.ok(typeof init?.body === 'string')
          assert.deepEqual(JSON.parse(init.body), { file_id: 'hidden-bot-id' })
          return success({ file_path: 'documents/file_1.txt', file_size: 10 })
        }
        if (url.endsWith('/documents/file_1.txt')) return new Response(notes.bytes)
        assert.ok(url.endsWith('/sendDocument'))
        const data = init?.body as FormData
        assert.equal(data.get('chat_id'), '601')
        assert.equal(data.get('message_thread_id'), '9')
        assert.equal(data.get('caption'), 'Caption')
        const file = data.get('document') as File
        assert.equal(file.name, notes.name)
        assert.equal(await file.text(), 'Only this!')
        return success({ message_id: 8, chat: { id: 601, type: 'private' } })
      },
    })
    t.after(async () => {
      await channel.stop()
      await files.close()
    })
    await channel.start()
    await done.promise
    const inbox = files.list()
    assert.equal(inbox.conversations.length, 1)
    const room = inbox.conversations[0]!
    assert.equal(room.files.length, 1)
    assert.doesNotMatch(JSON.stringify(inbox), /hidden-bot-id|ask reveal|fixture/)
    assert.deepEqual(requests, [])
    assert.equal(
      Buffer.from((await files.download(room.files[0]!.id, owner)).bytes).toString(),
      'Only this!',
    )
    const { revision } = draft(files, room.id)
    assert.equal(requests.length, 2)
    assert.deepEqual(await files.decide(approve(room.id, revision), owner), { status: 'sent' })
    assert.equal(requests.length, 3)
  },
)

test('channel grants reject replaced, expired, revoked and stale previews and never retry unknown deliveries after restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-channel-files-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let now = 1700000000000
  let sends = 0
  const transfer: ChannelTransfer = {
    source: 'slack',
    account: ['TTEST', 'ATEST', 'UOWNER'],
    ...all,
    download: async () => notes.bytes,
    upload: async () => {
      sends++
      throw new Error('private credentials')
    },
  }
  const files = new ChannelFiles(directory, () => now)
  t.after(() => files.close())
  files.bind(transfer)
  files.observe('slack', direct, 'one', [sample])
  const id = files.list().conversations[0]!.id
  const expired = draft(files, id)
  now += 300001
  await assert.rejects(files.decide(approve(id, expired.revision), owner))
  const replaced = draft(files, id)
  const revoked = draft(files, id)
  await assert.rejects(files.decide(approve(id, replaced.revision), owner))
  files.forget(owner.session)
  await assert.rejects(files.decide(approve(id, revoked.revision), owner))
  const old = draft(files, id)
  files.bind({ ...transfer, account: ['TNEW', 'ANEW', 'UOTHER'] })
  assert.deepEqual(files.list().conversations, [])
  await assert.rejects(files.decide(approve(id, old.revision), owner))
  files.bind(transfer)
  const blocked = draft(files, id)
  const detach = files.subscribe((event) => {
    if (event.type === 'file.claimed') files.forget(owner.session)
  })
  assert.deepEqual(await files.decide(approve(id, blocked.revision), owner), { status: 'failed' })
  detach()
  assert.equal(sends, 0)
  const unknown = draft(files, id)
  assert.deepEqual(await files.decide(approve(id, unknown.revision), owner), { status: 'unknown' })
  await files.close()
  const next = new ChannelFiles(directory, () => now)
  t.after(() => next.close())
  next.bind(transfer)
  next.observe('slack', direct, 'one', [sample])
  assert.equal(next.list().conversations[0]!.files.length, 1)
  assert.deepEqual(await next.decide(approve(id, unknown.revision), owner), { status: 'unknown' })
  assert.equal(sends, 1)
  assert.doesNotMatch(
    (await readFile(join(directory, 'channel-files.sqlite'))).toString(),
    /private credentials|Only this!|Caption|paired/,
  )
  next.remove(id)
  assert.deepEqual(next.list().conversations, [])
})

test('an unfinished Slack transfer cannot be shared after a lost stage, revoked session or unexpected upload URL', async (t) => {
  for (const failure of [
    'missing_scope',
    'untrusted_origin',
    'partial',
    'revoked',
    'lost_completion',
    'explicit_failure',
  ]) {
    const files = new ChannelFiles(':memory:')
    t.after(() => files.close())
    const requests: string[] = []
    let active = true
    const auth = { session: owner.session, active: () => active }
    files.bind(
      slackTransfer(settings, all, new AbortController().signal, async (input) => {
        assert.ok(typeof input === 'string')
        requests.push(input)
        if (input.endsWith('/files.getUploadURLExternal')) {
          if (failure === 'missing_scope') return Response.json({ ok: false, error: failure })
          return Response.json({
            ok: true,
            file_id: 'FNEW',
            upload_url:
              failure === 'untrusted_origin'
                ? 'https://outside.invalid/upload/v1/unknown'
                : 'https://files.slack.com/upload/v1/one',
          })
        }
        if (input.startsWith('https://files.slack.com/upload/')) {
          if (failure === 'partial') return new Response('provider failure', { status: 503 })
          if (failure === 'revoked') active = false
          return new Response('ok')
        }
        if (failure === 'lost_completion') throw new Error('private provider URL')
        return Response.json({ ok: false, error: 'provider declined' })
      }),
    )
    files.observe('slack', direct, 'Ev1')
    const room = files.list().conversations[0]!
    const preview = draft(files, room.id)
    const command = approve(room.id, preview.revision)
    const outcome = failure === 'lost_completion' ? 'unknown' : 'failed'
    assert.deepEqual(await files.decide(command, auth), { status: outcome })
    if (outcome === 'unknown')
      assert.deepEqual(await files.decide(command, owner), { status: 'unknown' })
    else await assert.rejects(files.decide(command, owner))
    assert.equal(
      requests.some((url) => url.includes('outside.invalid')),
      false,
    )
    assert.equal(
      requests.filter((url) => url.endsWith('files.completeUploadExternal')).length,
      failure === 'lost_completion' || failure === 'explicit_failure' ? 1 : 0,
    )
  }
})

test('Telegram bot file download rejects invalid paths and ambiguous or refused sends never replay', async (t) => {
  for (const outcome of ['unknown', 'failed'] as const) {
    const files = new ChannelFiles(':memory:')
    t.after(() => files.close())
    const requests: string[] = []
    const transfer = telegramTransfer(
      telegram,
      54321,
      new AbortController().signal,
      async (input) => {
        assert.ok(typeof input === 'string')
        requests.push(input)
        if (input.endsWith('/getFile'))
          return Response.json({
            ok: true,
            result: { file_path: '../private-document', file_size: 10 },
          })
        if (outcome === 'failed')
          return Response.json({
            ok: false,
            error_code: 400,
            description: 'private provider error',
          })
        throw new Error('sensitive URL ' + input)
      },
    )
    files.bind(transfer)
    files.observe('telegram', ['601', 'main'], '1', [sample])
    const room = files.list().conversations[0]!
    await assert.rejects(files.download(room.files[0]!.id, owner), { status: 409 })
    const command = approve(room.id, draft(files, room.id).revision)
    assert.deepEqual(await files.decide(command, owner), { status: outcome })
    if (outcome === 'unknown')
      assert.deepEqual(await files.decide(command, owner), { status: 'unknown' })
    else await assert.rejects(files.decide(command, owner))
    assert.equal(requests.length, 2)
    assert.ok(requests[0]!.endsWith('/getFile'))
    assert.ok(requests[1]!.endsWith('/sendDocument'))
  }
})
