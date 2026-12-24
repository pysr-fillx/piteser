import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { parseInput, runInput } from '@piteser/ag-ui'
import {
  ask,
  attachmentLimits,
  attachmentTypes,
  command,
  type AttachmentContent,
  type ChatContext,
  type Command,
  type Model,
} from '@piteser/core'
import { createModels } from '@piteser/models'

const local = { provider: 'cod', model: 'local' } as const
const room = 'topic'
const owner = 'paired-browser'
const note = {
  name: 'notes.md',
  type: 'text/markdown',
  bytes: Buffer.from('private project notes'),
} as const
const input = { ...local, prompt: '', threadId: room, runId: 'first' }
const ignore = () => {}
const config = {
  cod: '/fixture/cod',
  claude: '/fixture/claude',
  key: 'fake',
  codModel: 'local',
  codeoModel: 'gpt-6.3-astra',
  claudeModel: 'claude-opus',
}
function fixture(t: TestContext, directory = ':memory:') {
  const calls: ChatContext[] = []
  const store = new Store(directory)
  const agent = new Agent(
    store,
    {
      providers: () => [
        {
          id: 'cod',
          label: 'Local',
          models: ['local', 'unsupported'],
          defaultModel: 'local',
          available: true,
          attachmentTypes: { local: [...attachmentTypes] },
        },
      ],
      async *generate(context) {
        calls.push(context)
        yield 'Received.'
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected action') },
  )
  const dispatch = (cmd: Command) => agent.dispatch(randomUUID(), cmd, 'web', owner)
  t.after(async () => {
    if (store.db.isOpen) await agent.close()
  })
  return { calls, agent, store, files: agent.files, dispatch }
}

test('AG-UI carries only selected IDs and requires a message or attachment', () => {
  const id = randomUUID()
  const request = { ...input, attachmentIds: [id] }
  assert.deepEqual(parseInput(runInput(request)), request)
  for (const ids of [[], ['../name'], [id, id], Array.from({ length: 5 }, () => randomUUID())]) {
    assert.equal(ask.safeParse({ ...input, attachmentIds: ids }).success, false)
  }
  assert.equal(ask.safeParse({ ...input, prompt: ' ' }).success, false)
  assert.equal(
    command.safeParse({ type: 'discussion.comment', id: room, body: ' ' }).success,
    false,
  )
  assert.equal(
    command.safeParse({
      type: 'discussion.create',
      id: room,
      title: '',
      body: '',
      attachmentIds: [id],
    }).success,
    false,
  )
})

test('uploads expire and are private to the staging PWA session', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { files, agent, calls } = fixture(t)
  const f = files.upload(note, 'web', owner)
  assert.throws(() => files.upload(note, 'telegram', owner), { status: 403 })
  assert.throws(() => files.read(f.id, 'other'), { status: 404 })
  assert.throws(() => files.remove(f.id, 'other'), { status: 404 })
  assert.throws(() => files.prepare([f.id]), { status: 403 })
  const task = { ...input, attachmentIds: [f.id] }
  await assert.rejects(agent.run(task, 'slack', ignore, undefined, owner), { status: 403 })
  t.mock.timers.tick(3600001)
  assert.throws(() => files.read(f.id, owner), { status: 404 })
  assert.throws(() => files.prepare([f.id], owner), { status: 404 })
  assert.equal(calls.length, 0)
  const active = files.upload(note, 'web', owner)
  const other = files.upload(note, 'web', 'other')
  files.forget(owner)
  assert.throws(() => files.read(active.id, owner), { status: 404 })
  assert.deepEqual(files.read(other.id, 'other').attachment, other)
  files.remove(other.id, 'other')
  assert.throws(() => files.read(other.id, 'other'), { status: 404 })
})

test('chat commits file metadata atomically, sends bytes once and clears them on deletion', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { agent, store, calls, files } = fixture(t, dir)
  const f = files.upload(note, 'web', owner)
  const task = { ...input, attachmentIds: [f.id] }
  await assert.rejects(agent.run(task, 'web', ignore, undefined, 'other'), { status: 404 })
  await assert.rejects(
    agent.run({ ...task, model: 'unsupported' }, 'web', ignore, undefined, owner),
    { status: 422 },
  )
  assert.equal(store.revision, 0)
  store.db.exec(
    "CREATE TRIGGER failure BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'test rollback'); END;",
  )
  await assert.rejects(agent.run(task, 'web', ignore, undefined, owner), /test rollback/)
  assert.throws(() => files.read(f.id, 'other'), { status: 404 })
  assert.equal(store.read('thread', room), undefined)
  store.db.exec('DROP TRIGGER failure')
  const turn = await agent.run(task, 'web', ignore, undefined, owner)
  assert.deepEqual(turn.attachments, [f])
  assert.equal(store.read('thread', room)?.title, note.name)
  assert.deepEqual(Buffer.from(calls[0]!.attachments![0]!.bytes), note.bytes)
  assert.throws(() => files.remove(f.id, owner), { status: 404 })
  await assert.rejects(agent.run({ ...task, runId: 'repeat' }, 'web', ignore, undefined, owner), {
    status: 404,
  })
  await agent.run({ ...input, runId: 'next', prompt: 'What now?' }, 'web', ignore)
  assert.equal(calls[1]?.attachments, undefined)
  assert.doesNotMatch(JSON.stringify(calls[1]), /notes.md|private project notes/)
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /notes.md|private project notes|paired-browser/,
  )
  assert.doesNotMatch(
    JSON.stringify(store.read('thread', room)),
    /private project notes|paired-browser/,
  )
  await agent.close()
  const restored = fixture(t, dir)
  assert.deepEqual(restored.store.read('thread', room)?.turns[0]?.attachments, [f])
  assert.deepEqual(Buffer.from(restored.files.read(f.id, 'other').bytes), note.bytes)
  await restored.dispatch({ type: 'thread.delete', id: room })
  assert.throws(() => restored.files.read(f.id, owner), { status: 404 })
})

test(
  'a discussion shares only the selected post or comment files with compatible invitees',
  { timeout: 5000 },
  async (t) => {
    const { store, calls, files, dispatch } = fixture(t)
    const root = files.upload(note, 'web', owner)
    const child = files.upload({ ...note, name: 'other.txt', type: 'text/plain' }, 'web', owner)
    await dispatch({
      type: 'discussion.create',
      id: room,
      title: 'Review',
      body: '',
      attachmentIds: [root.id],
    })
    await dispatch({ type: 'discussion.comment', id: room, body: '', attachmentIds: [child.id] })
    const post = store.read('discussion', room)!
    const comment = post.comments[0]!
    assert.deepEqual(post.attachments, [root])
    assert.deepEqual(comment.attachments, [child])
    assert.equal('attachments' in store.discussions()[0]!, false)
    const participant = { ...local, name: 'Ada', role: 'Review' }
    const start = {
      type: 'discussion.start',
      id: room,
      participants: [participant, { ...participant, name: 'Bo' }],
    } as const
    await assert.rejects(
      dispatch({
        ...start,
        participants: [participant, { ...participant, name: 'Bo', model: 'unsupported' }],
      }),
      { status: 422 },
    )
    assert.equal(calls.length, 0)
    for (const [target, expected] of [
      [{}, root],
      [{ parentId: comment.id }, child],
    ] as const) {
      const done = Promise.withResolvers<void>()
      const unsubscribe = store.subscribe((event) => {
        if (event.type === 'discussion.completed') done.resolve()
      })
      await dispatch({ ...start, ...target, participants: [...start.participants] })
      await done.promise
      unsubscribe()
      assert.equal(calls.length, 2)
      for (const call of calls.splice(0))
        assert.deepEqual(
          call.attachments?.map((item) => item.attachment),
          [expected],
        )
    }
    await dispatch({ type: 'discussion.delete', id: room })
    for (const file of [root, child])
      assert.throws(() => files.read(file.id, owner), { status: 404 })
  },
)

test('combined request bounds reject excess data without consuming staged files', (t) => {
  const { files } = fixture(t)
  const bytes = Buffer.alloc(attachmentLimits.bytes, 32)
  bytes.write('%PDF-1.7\n')
  bytes.write('%%EOF', bytes.length - 5)
  const pdf = { name: 'report.pdf', type: 'application/pdf', bytes }
  const first = files.upload(pdf, 'web', owner)
  const second = files.upload(pdf, 'web', owner)
  const third = files.upload(note, 'web', owner)
  assert.throws(() => files.prepare([first.id, second.id, third.id], owner), { status: 413 })
  assert.deepEqual(files.prepare([first.id, second.id], owner)?.attachments, [first, second])
})

test('many tiny uploads count against both temporary and durable storage quotas', (t) => {
  const { files, store } = fixture(t)
  for (let i = 0; i < 128; i++) files.upload(note, 'web', owner)
  assert.throws(() => files.upload(note, 'web', owner), { status: 413 })
  files.forget(owner)
  store.db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO files(id,name,type,size,bytes,kind,entity)
    SELECT 'item-'||i,'a.txt','text/plain',1,x'61','thread','past' FROM n
  `)
  assert.throws(() => files.upload(note, 'web', owner), { status: 413 })
  store.commit('cleanup', { type: 'thread.deleted', id: 'past' })
  assert.equal(files.upload(note, 'web', owner).name, note.name)
})

function binary(
  name: string,
  type: AttachmentContent['attachment']['type'],
  bytes: Buffer,
): AttachmentContent {
  return { attachment: { id: randomUUID(), name, type, size: bytes.length }, bytes }
}

const picture = binary(
  'photo 1.png',
  'image/png',
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const pdf = binary('report.pdf', 'application/pdf', Buffer.from('%PDF-1.5\n%%EOF\n'))
const text = binary('รายงาน.md', 'text/markdown', note.bytes)
const data = (file: AttachmentContent) => Buffer.from(file.bytes).toString('base64')
const signal = new AbortController().signal
const noNetwork: typeof fetch = async () => assert.fail('Unexpected network request')
async function generate(
  models: ReturnType<typeof createModels>,
  selection: Model,
  attachments: AttachmentContent[],
) {
  const context: ChatContext = {
    threadId: 'thread',
    runId: 'request',
    selection,
    attachments,
    prompt: 'Summarize this.',
    memories: [],
    tasks: [],
    history: [{ prompt: 'Earlier', reply: 'Answer' }],
  }
  const result: string[] = []
  for await (const chunk of models.generate(context, signal)) result.push(chunk)
  return result
}

test('TanStack sends selected text, images and PDFs in Codeo Responses parts only on the last message', async () => {
  const requests: Request[] = []
  const models = createModels(config, async (url, init) => {
    requests.push(new Request(url, init))
    const events = [
      {
        type: 'response.output_text.delta',
        item_id: 'msg',
        content_index: 0,
        output_index: 0,
        delta: 'Received.',
      },
      {
        type: 'response.completed',
        response: {
          id: 'resp',
          model: config.codeoModel,
          status: 'completed',
          output: [
            {
              type: 'message',
              id: 'msg',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Received.' }],
            },
          ],
        },
      },
    ]
    return new Response(
      events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const selection = { provider: 'codeo', model: config.codeoModel } as const
  assert.deepEqual(await generate(models, selection, [text, picture, pdf]), ['Received.'])
  const body = JSON.parse(await requests[0]!.text())
  assert.equal(body.store, false)
  assert.equal(body.tools, undefined)
  assert.doesNotMatch(
    JSON.stringify(body.input.slice(0, -1)),
    /notes|รายงาน|base64|report\.pdf|photo 1/,
  )
  const [question, image, document] = body.input.at(-1).content
  assert.equal(question.type, 'input_text')
  assert.match(question.text, /private project notes/)
  assert.match(question.text, /รายงาน.md/)
  assert.equal(image.type, 'input_image')
  assert.equal(image.image_url, 'data:image/png;base64,' + data(picture))
  assert.equal(document.type, 'input_file')
  assert.equal(document.filename, pdf.attachment.name)
  assert.equal(document.file_data, 'data:application/pdf;base64,' + data(pdf))
  const unknown = createModels({ ...config, codeoModel: 'unconfirmed' }, noNetwork)
  assert.deepEqual(
    unknown.providers().find((item) => item.id === 'codeo')!.attachmentTypes?.unconfirmed,
    ['text/plain', 'text/markdown', 'text/csv'],
  )
  await assert.rejects(generate(unknown, { ...selection, model: 'unconfirmed' }, [pdf]))
})

test('Codex receives owner-only temporary images before the model flag, removes files and gates PDFs', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'piteser-fake-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const binaryPath = join(directory, 'client')
  writeFileSync(
    binaryPath,
    `#!${process.execPath}
    const fs=require('node:fs')
    const args=process.argv.slice(2)
    const index=args.indexOf('--image')
    const path=args[index+1]
    const content=fs.readFileSync(path).toString('base64')
    const mode=fs.statSync(path).mode & 0o777
    const prompt=fs.readFileSync(0,'utf8')
    process.stdout.write(JSON.stringify({path,content,mode,index,model:args.indexOf('--model'),prompt}))
  `,
    { mode: 0o700 },
  )
  const models = createModels({ ...config, cod: binaryPath }, noNetwork)
  await assert.rejects(generate(models, local, [pdf]))
  const answer = JSON.parse((await generate(models, local, [picture, text])).join(''))
  assert.ok(answer.index >= 0 && answer.index < answer.model)
  assert.equal(answer.mode, 0o600)
  assert.equal(answer.content, data(picture))
  assert.equal(existsSync(answer.path), false)
  assert.match(answer.prompt, /private project notes/)
  assert.doesNotMatch(answer.prompt, /iVBORw0K/)
})

test('Claude receives a single NDJSON user request with binary sources and returns only the final result', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'piteser-fake-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const binaryPath = join(directory, 'client')
  writeFileSync(
    binaryPath,
    `#!${process.execPath}
    const fs=require('node:fs')
    const args=process.argv.slice(2)
    const stdin=fs.readFileSync(0,'utf8')
    if(!stdin.endsWith('\\n') || stdin.trim().includes('\\n')) process.exit(1)
    const {message}=JSON.parse(stdin)
    process.stdout.write(JSON.stringify({type:'user',echo:'x'.repeat(700000)})+'\\n')
    console.log('private diagnostic')
    console.log(JSON.stringify({type:'assistant',content:'private event'}))
    console.log(JSON.stringify({type:'result',subtype:'success',result:JSON.stringify({message,args})}))
  `,
    { mode: 0o700 },
  )
  const models = createModels({ ...config, claude: binaryPath }, noNetwork)
  const selection = { provider: 'claude', model: config.claudeModel } as const
  const answer = JSON.parse((await generate(models, selection, [picture, text, pdf])).join(''))
  assert.equal(answer.message.role, 'user')
  const [image, doc, question] = answer.message.content
  assert.deepEqual(image, {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: data(picture) },
  })
  assert.deepEqual(doc, {
    type: 'document',
    source: { type: 'base64', media_type: 'application/pdf', data: data(pdf) },
  })
  assert.equal(question.type, 'text')
  assert.match(question.text, /private project notes/)
  for (const flag of ['--input-format', '--output-format'])
    assert.equal(answer.args[answer.args.indexOf(flag) + 1], 'stream-json')
  assert.ok(answer.args.includes('--verbose'))
  assert.equal(answer.args[answer.args.indexOf('--tools') + 1], '')
  writeFileSync(
    binaryPath,
    `#!${process.execPath}
    require('node:fs').readFileSync(0)
    console.log(JSON.stringify({type:'result',subtype:'error',is_error:true,result:'private upstream detail'}))
  `,
  )
  await assert.rejects(generate(models, selection, [picture]), { message: 'Model request failed.' })
})
