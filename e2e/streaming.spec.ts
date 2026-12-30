import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser' })

test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 812 } })

test.beforeEach(async ({ page, app }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
})

test('the compact private composer keeps its draft through file and model options and unfolding', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const field = composer(page)
  const add = button(page, 'Quick actions')
  await expect(field).toHaveAttribute('placeholder', 'Ask Piteser privately…')
  await field.fill('Check my draft')
  await add.click()
  await button(page, 'Choose a model').click()
  await button(page, 'Close').click()
  await button(page, 'Attach files').click()
  await page.getByLabel('Choose files').setInputFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic draft'),
  })
  await add.click()
  await expect(button(page, 'Remove draft.txt')).toBeVisible()
  await expect(field).toHaveValue('Check my draft')
  await page.setViewportSize({ width: 951, height: 669 })
  await field.press('End')
  await field.press('Enter')
  await expect(field).toHaveValue('Check my draft\n')
  await field.press('Control+Enter')
  await expect(page.getByRole('article')).toContainText('Piteser received draft.txt')
})

async function advance(page: Page, app: Fixture, title: string) {
  const response = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: { requestId: crypto.randomUUID(), command: { type: 'task.create', title } },
  })
  expect(response.ok()).toBe(true)
}

test('a delayed first thread read cannot replace a finished reply with Thinking', async ({
  page,
  app,
}) => {
  // Keep the first real SQLite snapshot in flight across both stream checkpoints.
  await page.evaluate(() => {
    const request = window.fetch.bind(window)
    let first = true
    window.fetch = async (path, init) => {
      if (!first || typeof path !== 'string' || !path.startsWith('/api/threads/'))
        return request(path, init)
      first = false
      const response = await request(path, init)
      const snapshot = await response.json()
      document.documentElement.dataset.heldTurn = snapshot.turns.at(-1).status
      await new Promise<void>((resolve) =>
        window.addEventListener('release-thread', () => resolve(), { once: true }),
      )
      document.documentElement.dataset.heldTurn = 'released'
      return Response.json(snapshot)
    }
  })
  await button(page, 'New chat').click()
  await composer(page).fill('Show a streaming example')
  await button(page, 'Send message').click()
  const reply = page.locator('article .prose')
  await expect(reply.locator('strong')).toHaveText('Ready')
  await expect(page.locator('html')).toHaveAttribute('data-held-turn', 'running')
  await advance(page, app, 'Show details')
  await expect(reply.getByRole('table')).toContainText('Verified')
  await advance(page, app, 'Finish reply')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('release-thread')))
  await expect(page.locator('html')).toHaveAttribute('data-held-turn', 'released')
  await expect(reply).toHaveAttribute('aria-busy', 'false')
  await expect(reply.getByRole('link')).toHaveAttribute('href', 'https://example.test/report')
  await expect(button(page, 'Stop reply')).toHaveCount(0)
})

test('streaming Markdown stays in place and enables links and copy only after completion', async ({
  app,
  page,
}) => {
  // Restrict the clipboard substitute to this test page, including WebKit.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text
        },
      },
    })
  })
  await button(page, 'New chat').click()
  await composer(page).fill('Show a streaming example')
  await button(page, 'Send message').click()
  const reply = page.locator('article .prose')
  await expect(reply.locator('strong')).toHaveText('Ready')
  await expect(button(page, 'Stop reply')).toBeVisible()
  await advance(page, app, 'Show details')
  await expect(reply.getByRole('table')).toContainText('Verified')
  await expect(reply.getByRole('link')).toHaveCount(0)
  await expect(reply.getByRole('img')).toHaveCount(0)
  await expect(button(page, 'Copy reply')).toHaveCount(0)
  await expect(button(page, 'Copy code')).toBeDisabled()
  // Read the top of a long reply with the keyboard-sized viewport. Finishing
  // the response must not jump back to the bottom or reflow the answer.
  const pane = page.getByRole('region', { name: 'Conversation' })
  await page.setViewportSize({ width: 375, height: 240 })
  await expect.poll(() => pane.evaluate((node) => node.scrollTop)).toBeGreaterThan(80)
  await pane.evaluate((node) => node.scrollTo(0, 0))
  await expect(button(page, 'Scroll to latest')).toBeVisible()
  const height = await reply.evaluate(async (node) => {
    await document.fonts.ready
    return node.getBoundingClientRect().height
  })
  await advance(page, app, 'Finish reply')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await expect(reply.getByRole('link')).toHaveAttribute('href', 'https://example.test/report')
  await expect(reply.locator('img')).toHaveCount(0)
  expect((await reply.boundingBox())?.height).toBeCloseTo(height, 0)
  expect(await pane.evaluate((node) => node.scrollTop)).toBe(0)
  await button(page, 'Scroll to latest').click()
  await expect(button(page, 'Scroll to latest')).toBeHidden()
  await page.setViewportSize({ width: 375, height: 812 })

  const code = 'const ready = true\nconsole.log(ready)'
  await button(page, 'Copy code').click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', code)
  await button(page, 'Copy reply').click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', /^\*\*Ready\*\*\. \[Report\]/)
  expect(await page.locator('html').getAttribute('data-copied')).toContain(
    '```ts\n' + code + '\n```',
  )
})
