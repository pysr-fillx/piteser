import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isolatedCheck } from '../packages/agent/src/isolated-check.ts'

const signal = new AbortController().signal
const unavailable = { status: 'unavailable' }
const passing = 'import { test } from "node:test"; test("ok", () => {})'
const docker = { skip: process.env.PITESER_TEST_DOCKER !== '1' }

// Opt in on a host with the local node:24-slim image. Normal CI needs no daemon.
test('run only reviewed tests and sources in an offline, non-root container', docker, async () => {
  const files = new Map([
    ['src/value.ts', 'export const value: number = 3'],
    ['wrangler.jsonc', '{"test":3}'],
    ['unused.js', 'throw new Error("not a test")'],
    [
      'test/a.test.ts',
      `
      import { test } from 'node:test'
      import assert from 'node:assert/strict'
      import { networkInterfaces } from 'node:os'
      import { readFileSync } from 'node:fs'
      import { value } from '../src/value.ts'
      test('staged files', () => {
        assert.equal(value, JSON.parse(readFileSync('wrangler.jsonc', 'utf8')).test)
        assert.equal(process.cwd(), '/work')
      })
      test('isolated', () => {
        assert.equal(process.getuid(), 65534)
        assert.equal(process.env.HOME, undefined)
        assert.equal(process.permission.has('child'), false)
        assert.equal(process.permission.has('fs.write', '/work/a.js'), false)
        assert.equal(process.permission.has('fs.read', '/outside'), false)
        assert.deepEqual(Object.keys(networkInterfaces()).filter(k => k !== 'lo'), [])
      })
      test.skip('ignored', () => {})
    `,
    ],
    // Exercise the Docker stream across more than a second of quiet test time.
    ['b.spec.mjs', passing + '; await new Promise(resolve => setTimeout(resolve, 1500))'],
  ])
  assert.deepEqual(await isolatedCheck(files, signal), { status: 'passed', passed: 3, failed: 0 })
})

test(
  'only the final test counts are returned, without skipped tests or diagnostics',
  docker,
  async () => {
    const files = new Map([
      [
        'a.test.js',
        passing +
          `
    test('failure', () => {
      console.log('[999,0]')
      throw new Error("private diagnostic")
    })
  `,
      ],
    ])
    assert.deepEqual(await isolatedCheck(files, signal), { status: 'failed', passed: 1, failed: 1 })
    files.set('a.test.js', 'import { test } from "node:test"; test.skip("ignored", () => {})')
    assert.deepEqual(await isolatedCheck(files, signal), unavailable)
    files.set('a.test.js', 'console.log("[99,0]"); process.exit(0)')
    assert.deepEqual(await isolatedCheck(files, signal), unavailable)
  },
)

test('abort a live offline check without returning a partial result', docker, async () => {
  const files = new Map([['a.test.js', 'setInterval(() => {}, 1000)']])
  await assert.rejects(isolatedCheck(files, AbortSignal.timeout(1000)), { name: 'TimeoutError' })
})
