import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, specialistContext, Store, type SpecialistContext } from '@piteser/agent'
import {
  currentPatch,
  patchFiles,
  type ChatContext,
  type Command,
  type PatchWorkspace,
} from '@piteser/core'

const target = {
  repo: 'Cashmine-ai/example',
  root: 'jobs',
  sha: 'a'.repeat(40),
  files: ['send.mjs', 'send.test.mjs'],
}
const code = "export const day = 'Tue'\n"
const updated = code.replace('Tue', 'Mon')
const change = { file: 'send.mjs', before: "'Tue'", after: "'Mon'" }
const fixtureSecret = 'xoxb-' + 'credentialplaceholder'
const testCode = 'export const token = "' + fixtureSecret + '"\n'
const proposal = (edits: (typeof change)[]) =>
  JSON.stringify({
    finding: 'Schedule is defined in code.',
    evidence: 'send.mjs:1 sets the day.',
    edits,
  })
const engineer = 'cashmine-engineer'
const signal = new AbortController().signal

function repository(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-approval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'repo')
  const root = join(path, 'jobs')
  mkdirSync(root, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8',
      cwd: path,
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  const original = join(root, 'send.mjs')
  writeFileSync(original, code)
  writeFileSync(join(root, 'send.test.mjs'), testCode)
  writeFileSync(join(root, 'private.mjs'), testCode)
  symlinkSync('send.mjs', join(root, 'alias.mjs'))
  git('add', '-A')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Example')
  const workspace = { ...target, sha: git('rev-parse', 'HEAD') }
  const file = join(dir, 'specialist-workspaces.json')
  writeFileSync(
    join(dir, 'specialist-projects.json'),
    JSON.stringify([{ repo: target.repo, path }]),
    { mode: 0o600 },
  )
  const configure = (value: unknown) => {
    writeFileSync(file, JSON.stringify([value]), { mode: 0o600 })
    return specialistContext(dir)
  }
  return { dir, path, file, workspace, original, configure }
}

function board(t: TestContext, specialists: SpecialistContext, answers: string[]) {
  const store = new Store(':memory:')
  const calls: ChatContext[] = []
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Test', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context) {
        calls.push(context)
        yield context.patchRequest ? answers.shift()! : 'Reviewed.'
      },
    },
    { connections: [], lookup: async () => assert.fail(), specialists },
  )
  t.after(() => agent.close())
  const get = (id: string) => store.read('bot', id)!
  const cmd = {
    type: 'discussion.delegate' as const,
    id: 'board',
    specialists: [get(engineer), get('cashmine-maintainer')],
    coordinator: get('piteser'),
    create: { title: 'Schedule', body: 'Adjust Monday delivery.' },
  }
  const done = Promise.withResolvers<void>()
  store.subscribe(({ type }) => {
    if (
      type === 'discussion.completed' ||
      type === 'discussion.cancelled' ||
      type === 'discussion.failed'
    )
      done.resolve()
  })
  const post = () => store.read('discussion', cmd.id)
  const start = async (workspace?: PatchWorkspace) => {
    await agent.dispatch(
      randomUUID(),
      { ...cmd, ...(workspace ? { workspace } : {}) },
      'web',
      'paired',
    )
    await done.promise
    assert.equal(post()!.run?.status, 'completed')
    return post()!.comments[0]!
  }
  return { agent, store, cmd, post, start, calls, get, done }
}

function synthetic() {
  const checks: string[] = []
  const files = new Map([
    ['send.mjs', code],
    ['send.test.mjs', testCode],
  ])
  const tools: SpecialistContext = {
    scopes: { [engineer]: { repos: [target.repo], aws: false, workspaces: [target] } },
    read: async () => 'Map only',
    patch: {
      load: async () => files,
      check: async (input) => {
        const text = input.get('send.mjs')!
        checks.push(text)
        return text === code || text === updated
          ? { status: 'passed', passed: 2, failed: 0 }
          : { status: 'failed', passed: 1, failed: 1 }
      },
    },
  }
  return { tools, checks, files }
}

test('one reviewed engineer gets pinned source and a usable private diff with actual runner counts', async (t) => {
  const { path, workspace, original, configure } = repository(t)
  const service = configure(workspace)
  assert.deepEqual(service.scopes[engineer]?.workspaces, [workspace])
  assert.equal(service.scopes['cashmine-maintainer']?.workspaces, undefined)
  assert.equal(service.scopes['fillx-engineer']?.workspaces, undefined)
  const { tools, checks } = synthetic()
  service.patch!.check = tools.patch!.check
  const { start, calls, store, agent } = board(t, service, [proposal([change])])
  writeFileSync(original, 'unstaged')
  const report = await start(workspace)
  assert.equal(readFileSync(original, 'utf8'), 'unstaged')
  assert.deepEqual(checks, [code, updated])
  assert.equal(report.takeaway, 'Draft ready. 2 tests passed offline.')
  assert.equal(report.projectRead, 'checked')
  assert.equal(report.projectChecks?.[0]?.cloud, 'skipped')
  assert.equal(report.projectChecks?.[0]?.snapshots[0]?.sha, workspace.sha)
  assert.equal(report.projectChecks?.[0]?.snapshots[0]?.repo, workspace.repo)
  assert.doesNotMatch(JSON.stringify(report.projectChecks), /send\.mjs|private|unstaged/)
  assert.ok(calls.every((input) => !('recordProjectCheck' in input)))
  assert.deepEqual(report.patchCheck, {
    repo: workspace.repo,
    sha: workspace.sha,
    attempt: 1,
    reduced: false,
    baseline: { status: 'passed', passed: 2, failed: 0 },
    draft: { status: 'passed', passed: 2, failed: 0 },
  })
  const run = agent.timeline().runs[0]!
  assert.equal(run.kind, 'discussion')
  assert.equal(run.status, 'completed')
  assert.deepEqual(
    run.calls.map((call) => call.evidence.patch),
    [true, false, false],
  )
  assert.doesNotMatch(JSON.stringify(run), /export const day|@@ |send.mjs/)
  assert.ok(report.patch)
  assert.match(report.patch, /\+export const day = 'Mon'/)
  writeFileSync(original, code)
  execFileSync('/usr/bin/git', ['apply', '--check', '-'], { input: report.patch, cwd: path })
  assert.equal(calls.length, 3)
  assert.ok(calls[0]!.prompt.includes(code.trim()))
  assert.doesNotMatch(JSON.stringify(calls.slice(1)), /export const day|@@ /)
  assert.doesNotMatch(JSON.stringify(calls), new RegExp(fixtureSecret + '|unstaged'))
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /export const day/,
  )
  assert.doesNotMatch(JSON.stringify(store.discussions()), /send\.mjs|export const day/)
})

test('a stale approval, other project, changed team order, or channel cannot start a build', async (t) => {
  const { tools, checks } = synthetic()
  const { agent, get, cmd, start, calls } = board(t, tools, [])
  const request = { ...cmd, workspace: target }
  await assert.rejects(agent.dispatch(randomUUID(), request, 'slack', 'paired'), { status: 403 })
  await assert.rejects(agent.dispatch(randomUUID(), request, 'web'), { status: 403 })
  for (const input of [
    { ...request, workspace: { ...target, sha: 'b'.repeat(40) } },
    { ...request, workspace: { ...target, files: [...target.files, 'other.mjs'] } },
    { ...request, specialists: [...cmd.specialists].reverse() },
    { ...request, specialists: [get(engineer), get('fillx-engineer')] },
  ])
    await assert.rejects(agent.dispatch(randomUUID(), input, 'web', 'paired'), { status: 409 })
  assert.equal(calls.length, 0)
  await start()
  assert.deepEqual(checks, [])
  assert.equal(calls[0]!.patchRequest, undefined)
})

test('no links, secrets, moved refs, or unsafe settings can supply source', async (t) => {
  const { configure, workspace, file } = repository(t)
  for (const item of [
    { ...workspace, sha: 'a'.repeat(40) },
    ...['alias.mjs', 'private.mjs', 'absent.mjs'].map((f) => ({
      ...workspace,
      files: [...workspace.files, f],
    })),
  ]) {
    await assert.rejects(configure(item).patch!.load(engineer, item, signal))
  }
  await assert.rejects(configure(workspace).patch!.load('fillx-engineer', workspace, signal))
  for (const name of ['../other.mjs', 'env.json', 'secret.mjs', 'node_modules/index.js']) {
    assert.equal(
      configure({ ...workspace, files: [...workspace.files, name] }).scopes[engineer]?.workspaces,
      undefined,
    )
  }
  chmodSync(file, 0o644)
  assert.equal(configure(workspace).scopes[engineer]?.workspaces, undefined)
})

test('a failed candidate gets one repair using the original files and sanitized counts', async (t) => {
  const { tools, checks } = synthetic()
  const { calls, start } = board(t, tools, [
    proposal([{ ...change, after: "'Fri'" }]),
    proposal([change]),
  ])
  const result = await start(target)
  assert.equal(result.takeaway, 'Draft ready. 2 tests passed offline.')
  assert.equal(result.patchCheck?.attempt, 2)
  assert.deepEqual(checks, [code, code.replace('Tue', 'Fri'), updated])
  assert.match(calls[1]!.prompt, /1 failed/)
  assert.doesNotMatch(result.patch!, /Fri/)
})

test('invalid proposals never change scripts, original tests or unlisted files', async (t) => {
  for (const edits of [
    [{ ...change, file: '../send.mjs' }],
    [{ ...change, file: 'send.test.mjs', before: '' }],
    [{ ...change, after: fixtureSecret }],
    [{ ...change, before: 'missing' }],
  ]) {
    const { tools, checks } = synthetic()
    const { start } = board(t, tools, [proposal(edits), proposal(edits)])
    const result = await start(target)
    assert.equal(result.patch, undefined)
    assert.match(result.takeaway!, /No valid patch/)
    assert.deepEqual(checks, [code])
  }
})

test('an already implemented task needs no patch and a missing runner cannot produce a pass', async (t) => {
  const { tools } = synthetic()
  tools.patch!.check = async () => ({ status: 'unavailable' })
  for (const edits of [[], [change]]) {
    const { start } = board(t, tools, [proposal(edits)])
    const comment = await start(target)
    assert.match(comment.body, /Tests unavailable/)
    assert.equal(comment.patchCheck?.draft.status, edits.length ? 'unavailable' : undefined)
    assert.equal(!!comment.patch, edits.length > 0)
    assert.doesNotMatch(comment.body, /passed offline/)
  }
})

test('an existing Board assignment binds approval to the exact reviewed title and brief', async (t) => {
  const { tools, checks } = synthetic()
  const { agent, cmd, done } = board(t, tools, [proposal([change])])
  const { create, ...existing } = cmd
  await agent.dispatch(
    randomUUID(),
    { type: 'discussion.create', id: cmd.id, ...create },
    'web',
    'paired',
  )
  const review = { ...existing, workspace: target }
  for (const approved of [
    review,
    { ...review, reviewedBrief: { ...create, body: 'Different goal' } },
  ])
    await assert.rejects(agent.dispatch(randomUUID(), approved, 'web', 'paired'), { status: 409 })
  assert.deepEqual(checks, [])
  await agent.dispatch(randomUUID(), { ...review, reviewedBrief: create }, 'web', 'paired')
  await done.promise
  assert.deepEqual(checks, [code, updated])
})

test('source quotes in the engineer report stay private even if there is no patch', async (t) => {
  for (const edits of [[change], []]) {
    const { tools } = synthetic()
    const message = JSON.stringify({ finding: 'An engineer finding.', evidence: code, edits })
    const { calls, start } = board(t, tools, [message])
    const comment = await start(target)
    assert.ok(comment.body.includes(code.trim()))
    for (const other of calls.slice(1)) {
      assert.doesNotMatch(other.prompt, /export const day|engineer finding/)
      assert.match(other.prompt, /Baseline/)
    }
  }
})

test('a withdrawn failed change is discarded and a reduced test count cannot mark a patch ready', async (t) => {
  for (const withdraw of [true, false]) {
    const { tools } = synthetic()
    tools.patch!.check = async (files) =>
      files.get('send.mjs') === code
        ? { status: 'passed', passed: 5, failed: 0 }
        : { status: 'passed', passed: 1, failed: 0 }
    const { start, calls } = board(t, tools, [
      proposal([change]),
      proposal(withdraw ? [] : [change]),
    ])
    const comment = await start(target)
    assert.match(calls[1]!.prompt, /Fewer tests/)
    assert.equal(Boolean(comment.patch), !withdraw)
    assert.equal(comment.patchCheck?.reduced, withdraw ? undefined : true)
    assert.doesNotMatch(comment.takeaway!, /Draft ready/)
    assert.match(comment.body, withdraw ? /withdrawn/ : /Fewer tests/)
  }
})

test('operator observations only accompany a matching service, repository and revision', async (t) => {
  const { dir, workspace } = repository(t)
  const { loadWorkspaces } = await import('../packages/agent/src/patch-workspaces.ts')
  const settings = join(dir, 'specialist-workspaces.json')
  const receipt = {
    service: 'digest',
    date: '2026-01-01',
    event: 'manual delivery verified',
    channel: 'Slack',
  }
  writeFileSync(settings, JSON.stringify([{ ...workspace, observations: [receipt] }]), {
    mode: 0o600,
  })
  const service = loadWorkspaces(settings, [{ repo: workspace.repo, path: dir, aliases: [] }])
  assert.deepEqual(service.scopes.get(engineer), [workspace])
  const file = { path: 'send.mjs', line: 1 }
  const trace = {
    repo: workspace.repo,
    sha: workspace.sha,
    service: 'digest',
    runtime: 'Cloudflare Worker' as const,
    cron: '0 1 * * MON',
    manifest: file,
    entry: file,
    source: file,
  }
  const result = (change: Partial<typeof trace>) =>
    service.observations({
      checked: 1,
      hits: [],
      unavailable: 0,
      traces: [{ ...trace, ...change }],
    })
  assert.deepEqual(result({}), [{ repo: workspace.repo, sha: workspace.sha, ...receipt }])
  assert.equal(result({ repo: 'Cashmine-ai/different' }), undefined)
  assert.equal(result({ sha: 'a'.repeat(40) }), undefined)
  assert.equal(result({ service: 'other' }), undefined)
})

test('line anchors distinguish files, sides and hunk positions without changing the patch bytes', () => {
  const header = (path: string) => '='.repeat(67) + '\n--- a/' + path + '\n+++ b/' + path + '\n'
  const patch =
    header('a.ts') +
    '@@ -1,2 +1,2 @@\n first\n-removed\n+added\n@@ -80 +81 @@\n-again\n+next\n' +
    header('b.ts') +
    '@@ -2 +3 @@\n-old\n+new\n'
  const files = patchFiles(patch)
  assert.equal(files.flatMap((file) => file.lines.map((part) => part.line)).join(''), patch)
  assert.deepEqual(
    files.flatMap((file) => file.lines.flatMap(({ anchor }) => anchor ?? [])),
    [
      { path: 'a.ts', side: 'before', line: 2 },
      { path: 'a.ts', side: 'after', line: 2 },
      { path: 'a.ts', side: 'before', line: 80 },
      { path: 'a.ts', side: 'after', line: 81 },
      { path: 'b.ts', side: 'before', line: 2 },
      { path: 'b.ts', side: 'after', line: 3 },
    ],
  )
})

test('patch notes stay private across reruns and an outdated version cannot add or transfer comments', async (t) => {
  const { tools } = synthetic()
  const { agent, start, post, store, calls, cmd } = board(t, tools, [
    proposal([change]),
    proposal([{ ...change, after: "'Thu'" }]),
    proposal([change]),
  ])
  const send = (input: Command) => agent.dispatch(randomUUID(), input, 'web', 'owner')
  const first = await start(target)
  const note = {
    type: 'discussion.patch_note',
    id: cmd.id,
    patchId: first.id,
    runId: first.runId!,
    path: 'jobs/send.mjs',
    side: 'after',
    line: 1,
    text: 'Sensitive owner observation',
  } as const
  await assert.rejects(agent.dispatch(randomUUID(), note, 'web'), { status: 403 })
  await assert.rejects(agent.dispatch(randomUUID(), note, 'slack', 'owner'), { status: 403 })
  await assert.rejects(send({ ...note, path: 'not-reviewed.ts' }), { status: 409 })
  await assert.rejects(send({ ...note, line: 2 }), { status: 409 })
  await assert.rejects(send({ ...note, runId: 'old-run' }), { status: 409 })
  await send(note)
  const noted = post()!.comments[0]!
  assert.equal(noted.patchNotes?.[0]?.text, note.text)
  assert.equal(noted.patch, first.patch)
  assert.equal(post()!.commentCount, 3)
  assert.equal(calls.length, 3)
  for (const derived of [
    agent.snapshot(),
    agent.timeline(),
    store.db.prepare('SELECT * FROM events').all(),
  ]) {
    assert.doesNotMatch(JSON.stringify(derived), /Sensitive owner/)
  }
  const ref = {
    postId: cmd.id,
    patchId: first.id,
    runId: first.runId!,
    noteId: noted.patchNotes![0]!.id,
  }
  const feedback = {
    ...cmd,
    id: 'followup',
    feedback: ref,
    create: {
      title: 'Updated review',
      project: 'cashmine' as const,
      body: 'Only this edited sentence.',
    },
  }
  await assert.rejects(send({ ...feedback, create: { ...feedback.create, project: 'fillx' } }), {
    status: 409,
  })
  await send(feedback)
  await t.waitFor(() =>
    assert.equal(store.read('discussion', 'followup')?.run?.status, 'completed'),
  )
  assert.match(calls[3]!.prompt, /Only this edited sentence/)
  assert.doesNotMatch(JSON.stringify(calls.slice(3)), /Sensitive owner|export const day|@@ /)
  await send({
    type: 'discussion.delegate',
    id: cmd.id,
    specialists: cmd.specialists,
    coordinator: cmd.coordinator,
    workspace: target,
    reviewedBrief: cmd.create,
  })
  await t.waitFor(() => assert.equal(post()!.run?.status, 'completed'))
  assert.equal(currentPatch(post()!, noted), false)
  assert.equal(post()!.comments[0]?.patchNotes?.[0]?.text, note.text)
  assert.equal(post()!.comments[3]?.patchNotes, undefined)
  assert.doesNotMatch(JSON.stringify(calls), /Sensitive owner/)
  await assert.rejects(send(note), { status: 409 })
  await assert.rejects(send({ ...feedback, id: 'stale' }), { status: 409 })
  const erase = {
    type: 'discussion.patch_note_remove',
    id: cmd.id,
    runId: first.runId!,
    patchId: first.id,
    noteId: ref.noteId,
  } as const
  await send(erase)
  await assert.rejects(send(erase), { status: 409 })
  assert.doesNotMatch(JSON.stringify(post()), /Sensitive owner/)
})
