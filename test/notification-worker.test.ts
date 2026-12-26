import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Script } from 'node:vm'
import { transformWithOxc } from 'vite'

// Compile the real worker as the PWA build does. The only clients and
// notification surface in this context are in-memory test doubles.
test('board and Slack alerts focus or open their destination, preserving older routes', async () => {
  const source = await readFile(new URL('../apps/web/worker/service.ts', import.meta.url), 'utf8')
  const { code } = await transformWithOxc(source, 'service.ts')
  const handlers = new Map<string, (event: object) => void>()
  const steps: unknown[] = []
  let existing = true
  let shown: { body: string; tag: string; data: object } | undefined
  const current = {
    focus() {
      steps.push('focused')
    },
    postMessage(value: unknown) {
      steps.push(structuredClone(value))
    },
  }
  new Script(code).runInNewContext({
    addEventListener(type: string, handler: (event: object) => void) {
      handlers.set(type, handler)
    },
    registration: {
      async showNotification(title: string, options: NonNullable<typeof shown>) {
        assert.equal(title, 'Piteser')
        shown = structuredClone(options)
      },
    },
    clients: {
      async matchAll() {
        return existing ? [current] : []
      },
      async openWindow(url: string) {
        steps.push(url)
      },
    },
  })
  async function fire(type: string, details: object) {
    const handler = handlers.get(type)
    assert.ok(handler)
    let pending: Promise<unknown> | undefined
    handler({
      ...details,
      waitUntil: (work: Promise<unknown>) => {
        pending = work
      },
    })
    assert.ok(pending)
    await pending
  }
  const tap = (data: object) =>
    fire('notificationclick', {
      notification: {
        data,
        close() {
          steps.push('closed')
        },
      },
    })
  await fire('push', {
    data: { json: () => ({ tag: 'piteser-board', body: 'Private details', url: '/private' }) },
  })
  assert.ok(shown)
  assert.equal(shown.body, 'A discussion is complete.')
  assert.equal(shown.tag, 'piteser-board')
  assert.doesNotMatch(JSON.stringify(shown), /private/i)
  await tap(shown.data)
  assert.deepEqual(steps.splice(0), ['closed', 'focused', { open: 'board' }])
  existing = false
  await tap(shown.data)
  assert.deepEqual(steps.splice(0), ['closed', '/#board'])
  await fire('push', {
    data: { json: () => ({ tag: 'piteser-mention', body: 'Private details', url: '/private' }) },
  })
  assert.equal(shown.body, 'A Slack request needs review.')
  assert.doesNotMatch(JSON.stringify(shown), /private/i)
  await tap(shown.data)
  assert.deepEqual(steps.splice(0), ['closed', '/#brief'])
  existing = true
  await tap(shown.data)
  assert.deepEqual(steps.splice(0), ['closed', 'focused', { open: 'brief' }])
  existing = false
  await tap({ approval: true })
  await tap({ approval: false })
  assert.deepEqual(steps, ['closed', '/#approvals', 'closed', '/#latest'])
})
