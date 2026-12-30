import { strict as assert } from 'node:assert'
import { scenario } from '../harness.ts'
import { sampleStatus } from '../tool-fixture.ts'

export default scenario('tool-contract', async ({ step }) => {
  const calls: number[] = []
  const tool = sampleStatus((id) => calls.push(id))
  assert.throws(() => tool.prepare({ run: 1, repository: 'other' }))
  const request = { run: 17 }
  const execute = tool.prepare(request)
  request.run = 42
  assert.deepEqual(calls, [])
  await assert.rejects(execute(AbortSignal.abort()))
  assert.deepEqual(calls, [])
  const result = await execute(new AbortController().signal)
  assert.deepEqual(result, { run: 17, status: 'failed' })
  assert.deepEqual(calls, [17])
  step('Preparation validates and captures arguments without running the tool', result)
})
