import assert from 'node:assert/strict'
import { ToolAudit } from '@piteser/core/audit'
import type { AgentModel } from '@piteser/core/runner'
import { investigate } from '../../apps/bot/src/investigate.ts'
import { journalTools } from '../../apps/bot/src/tools/journal.ts'
import { seedJournal } from '../../demo/journal.ts'
import { channelRun, privateRun, readerPolicy } from '../tool-fixture.ts'
import { scenario } from '../harness.ts'

export default scenario('investigation', async ({ now, directory, step }) => {
  await seedJournal(directory, now())
  const tools = journalTools(directory, {
    source: 'telegram',
    accountId: '12',
    channelId: '42',
    threadId: '7',
  })
  const { resource, permission } = tools[0]!.definition
  const policy = {
    ...readerPolicy,
    roles: [{ id: 'reader', permissions: [permission] }],
    bindings: readerPolicy.bindings.map((b) => ({ ...b, roleId: 'reader', resource })),
  }
  let requests = 0
  const model: AgentModel = async (request) => {
    requests++
    if (!request.steps.length)
      return { id: 'read', call: { name: 'telegram_read_thread', input: {} } }
    const evidence = JSON.stringify(request.steps)
    assert.match(evidence, /booked for Thursday/)
    assert.doesNotMatch(evidence, /usability notes|sign-in flow|file_id|TTEST/)
    return { answer: 'Thursday, according to the planning topic.' }
  }
  const run = (context: typeof privateRun) =>
    investigate(
      { directory, policy, model, tools },
      context,
      'When is the workshop?',
      new AbortController().signal,
    )
  await assert.rejects(run(channelRun), /No authorized tools/)
  assert.equal(requests, 0)
  const result = await run(privateRun)
  assert.equal(result.calls, 1)
  assert.equal(requests, 2)
  const audit = new ToolAudit(directory)
  try {
    assert.deepEqual(
      audit.recent().map((entry) => entry.tool),
      ['telegram_read_thread'],
    )
    step('private conversation investigation', { result, receipts: audit.recent() })
  } finally {
    audit.close()
  }
})
