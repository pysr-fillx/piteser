import { test as base, expect, type Page } from '@playwright/test'
import { runInput } from '@piteser/ag-ui'
import type { Command, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const model = { provider: 'cod', model: 'gpt-6.3-astra' } as const
const state = async (page: Page, app: Fixture): Promise<Workspace> =>
  (await page.request.get(app.origin + '/api/state')).json()

async function command(page: Page, app: Fixture, command: Command) {
  const response = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: { requestId: crypto.randomUUID(), command },
  })
  expect(response.ok()).toBe(true)
}

test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 812 } })

test.beforeEach(async ({ page, app }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await button(page, 'New chat').click()
})

async function sendFromHost(page: Page, app: Fixture, threadId: string, prompt: string) {
  const response = await page.request.post(app.origin + '/api/agent', {
    headers: { Origin: app.origin },
    data: runInput({ ...model, threadId, runId: threadId + '-reply', prompt }),
  })
  expect(response.ok()).toBe(true)
}

const openAlert = (page: Page) =>
  page.evaluate(() =>
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent('message', { data: { open: 'latest' } }),
    ),
  )

test('a generic reply alert finds the completed answer despite a newer run, renamed chat and private draft', async ({
  page,
  app,
}) => {
  await sendFromHost(page, app, 'archive', 'Archived thread')
  const old = (await state(page, app)).unread![0]!
  await command(page, app, {
    type: 'result.seen',
    id: old.id,
    kind: old.kind,
    revision: old.revision,
  })
  await sendFromHost(page, app, 'finished', 'Check the dates')
  const field = page.getByRole('textbox', { name: 'Message Piteser' })
  await field.fill('Wait for stop')
  await button(page, 'Send message').click()
  await expect(button(page, 'Stop reply')).toBeVisible()
  await expect.poll(async () => (await state(page, app)).threads.some((t) => t.running)).toBe(true)
  await field.fill('Keep this draft here')
  await command(page, app, { type: 'thread.rename', id: 'archive', title: 'Renamed agenda' })
  await openAlert(page)
  await expect(page.getByText('A new reply is ready.')).toBeVisible()
  await expect(field).toHaveValue('Keep this draft here')
  await field.blur()
  await openAlert(page)
  await expect(page.locator('[data-result="finished-reply"]')).toBeInViewport()
  await expect.poll(async () => (await state(page, app)).unread).toEqual([])
  await sidebar(page, 'Timeline')
  await expect(page.getByText('1 of 4 runs active · 3 slots available')).toBeVisible()
  await button(page, 'Open sidebar').click()
  await button(page, 'Open chat Wait for stop').click()
  await expect(field).toHaveValue('Keep this draft here')
  await button(page, 'Stop reply').click()
  await expect(page.locator('article')).toContainText('Run stopped.')
})

test('a reply alert lists matching unread chats and handles deletion without opening an unrelated result', async ({
  page,
  app,
}) => {
  await sendFromHost(page, app, 'first', 'First check')
  await sendFromHost(page, app, 'second', 'Second check')
  await command(page, app, {
    type: 'discussion.create',
    id: 'plan',
    title: 'Independent post',
    body: 'Plan',
  })
  await command(page, app, {
    type: 'discussion.start',
    id: 'plan',
    participants: [{ ...model, name: 'Ada', role: 'Check' }],
  })
  await expect.poll(async () => (await state(page, app)).unread?.length).toBe(3)
  await openAlert(page)
  const chooser = page.getByRole('dialog')
  await expect(chooser).toContainText('First check')
  await expect(chooser).toContainText('Second check')
  await expect(chooser).not.toContainText('Independent post')
  await command(page, app, { type: 'thread.delete', id: 'first' })
  await expect(chooser).not.toContainText('First check')
  await chooser.getByRole('button', { name: /Second check/ }).click()
  await expect(page.locator('[data-result="second-reply"]')).toBeInViewport()
  await expect.poll(async () => (await state(page, app)).unread?.map((r) => r.id)).toEqual(['plan'])
  await openAlert(page)
  await expect(chooser).toContainText('No unread chat replies.')
  await button(page, 'View recent runs').click()
  await expect(page.getByRole('region', { name: 'Execution timeline' })).toContainText(
    'Second check',
  )
})

test('search jumps to an older message and quotes it without reading the latest reply', async ({
  app,
  page,
}) => {
  const prompts = [
    'Plan the release',
    'Check the lavender shipment.',
    ...Array.from(
      { length: 7 },
      (_, i) => 'Item ' + i + ' ' + 'longer planning details '.repeat(8),
    ),
  ]
  for (const [number, prompt] of prompts.entries()) {
    const response = await page.request.post(app.origin + '/api/agent', {
      headers: { Origin: app.origin },
      data: runInput({
        ...model,
        threadId: 'planning',
        botId: 'planner',
        runId: 'entry-' + number,
        prompt,
      }),
    })
    expect(response.ok()).toBe(true)
  }
  await button(page, 'Open sidebar').click()
  await page.getByLabel('Search chats').fill('lavender')
  await button(page, 'Search messages').click()
  await button(page, 'Quote in this chat').click()
  await expect(page.locator('[data-prompt="entry-1"]')).toBeInViewport()
  const field = page.getByRole('textbox', { name: 'Message Planner' })
  await expect(field).toHaveValue('> Check the lavender shipment.')
  await field.fill('My own note')
  await expect(page.locator('[data-result="entry-8"]')).not.toBeInViewport()
  await expect(button(page, 'Scroll to latest')).toBeVisible()
  expect((await state(page, app)).unread?.map((item) => item.entryId)).toEqual(['entry-8'])
  await button(page, 'Scroll to latest').click()
  await expect.poll(async () => (await state(page, app)).unread).toEqual([])
  await expect(field).toHaveValue('My own note')
  await expect(page.getByRole('article')).toHaveCount(prompts.length)
})

test('an unread Board result opens the exact final comment and clears on viewing it', async ({
  page,
  app,
}) => {
  const id = 'review'
  await command(page, app, { type: 'discussion.create', id, title: 'Launch review', body: 'Plan' })
  await command(page, app, {
    type: 'discussion.start',
    id,
    participants: [{ ...model, name: 'Ada', role: 'Review' }],
  })
  await expect.poll(async () => (await state(page, app)).unread?.[0]?.id).toBe(id)
  const entry = (await state(page, app)).unread![0]!.entryId
  await button(page, 'Inbox').click()
  await page
    .getByRole('region', { name: 'Since you left' })
    .getByRole('button', { name: /Launch review/ })
    .click()
  await expect(page.locator('[data-result="' + entry + '"]')).toBeInViewport()
  await expect.poll(async () => (await state(page, app)).unread).toEqual([])
})

test('a queued follow-up survives refresh, accepts one edit and starts exactly once after success', async ({
  app,
  page,
}) => {
  const input = page.getByRole('textbox', { name: 'Message Piteser' })
  await input.fill('Show a streaming example')
  await button(page, 'Send message').click()
  await expect(page.locator('article strong')).toHaveText('Ready')
  await input.fill('A queued draft')
  await button(page, 'Queue follow-up').click()
  const queued = page.getByRole('region', { name: 'Follow-up' })
  await expect(queued).toContainText('A queued draft')
  await expect(input).toHaveValue('')
  await page.reload()
  await queued.getByRole('button', { name: /Queued/ }).click()
  await button(page, 'Edit').click()
  await page.getByRole('textbox', { name: 'Edit follow-up' }).fill('My edited next question')
  await button(page, 'Save edit').click()
  await expect(queued).toContainText('My edited next question')
  await command(page, app, { type: 'task.create', title: 'Show details' })
  // The restarted client has no prior streaming reader. Wait for a server
  // checkpoint before completing the synthetic answer.
  await expect.poll(async () => (await state(page, app)).tasks.length).toBe(1)
  await command(page, app, { type: 'task.create', title: 'Finish reply' })
  await expect(queued).toHaveCount(0)
  await expect(button(page, 'Copy reply')).toHaveCount(2)
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(page.getByRole('article').last()).toContainText('My edited next question')
  await expect(page.getByText('A queued draft')).toHaveCount(0)
})

test('a stopped run leaves a follow-up on hold for an explicit retry', async ({ app, page }) => {
  const input = page.getByRole('textbox', { name: 'Message Piteser' })
  await input.fill('Wait for stop')
  await button(page, 'Send message').click()
  await expect(button(page, 'Stop reply')).toBeVisible()
  await input.fill('My held message')
  await button(page, 'Queue follow-up').click()
  const queued = page.getByRole('region', { name: 'Follow-up' })
  await expect(queued).toContainText('My held message')
  await button(page, 'Stop reply').click()
  await queued.getByRole('button', { name: /On hold/ }).click()
  await expect(queued).toContainText('The previous reply stopped.')
  await expect(page.getByRole('article')).toHaveCount(1)
  expect((await state(page, app)).followUps![0]!.held).toBe('stopped')
  await button(page, 'Send now').click()
  await expect(queued).toHaveCount(0)
  await expect(button(page, 'Copy reply')).toHaveCount(1)
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(page.getByRole('article').last()).toContainText('My held message')
})

test('an unfocused chat and open dialog leave a completed reply unread until it is visible', async ({
  page,
  app,
}) => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false })
    window.dispatchEvent(new Event('blur'))
  })
  await page.getByRole('textbox', { name: 'Message Piteser' }).fill('Check my day')
  await button(page, 'Send message').click()
  await expect(button(page, 'Copy reply')).toBeVisible()
  await page.clock.install()
  await page.clock.fastForward(1000)
  expect((await state(page, app)).unread).toHaveLength(1)
  await button(page, 'Choose a model').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hasFocus')
    window.dispatchEvent(new Event('focus'))
  })
  await page.clock.fastForward(1000)
  expect((await state(page, app)).unread).toHaveLength(1)
  await button(page, 'Close').click()
  await expect.poll(async () => (await state(page, app)).unread).toEqual([])
})

test('the queue keeps the text field and stop control usable above a small phone keyboard', async ({
  page,
  app,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 320, height: 568 })
  const field = page.getByRole('textbox', { name: 'Message Piteser' })
  await field.fill('Wait for stop')
  await button(page, 'Send message').click()
  await expect(button(page, 'Stop reply')).toBeVisible()
  await field.fill('Discard this queued note')
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 220 })
    window.visualViewport!.dispatchEvent(new Event('resize'))
  })
  await expect(page.locator('html[data-keyboard][data-low-height]')).toHaveCount(1)
  const queue = button(page, 'Queue follow-up')
  const stop = button(page, 'Stop reply')
  await expect(queue).toBeVisible()
  // WebKit can report the previous frame's coordinates after the keyboard
  // attributes change. Require all three controls to fit in the same pass.
  await expect(async () => {
    for (const control of [queue, stop, field]) {
      const box = (await control.boundingBox())!
      expect(box).not.toBeNull()
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(320)
      expect(box.y + box.height).toBeLessThanOrEqual(220)
      expect(box.width).toBeGreaterThanOrEqual(control === field ? 100 : 44)
    }
  }).toPass({ timeout: 6000 })
  await queue.click()
  const card = page.getByRole('region', { name: 'Follow-up' })
  await expect(card).toContainText('Discard this queued note')
  await expect.poll(async () => (await field.boundingBox())?.width).toBeGreaterThanOrEqual(100)
  await page.evaluate(() => {
    Reflect.deleteProperty(window.visualViewport!, 'height')
    window.visualViewport!.dispatchEvent(new Event('resize'))
  })
  await card.getByRole('button', { name: /Queued/ }).click()
  await card.getByRole('button', { name: 'Remove' }).click()
  await expect(card).toHaveCount(0)
  await stop.click()
  await expect(page.getByRole('article').getByText('Run stopped.')).toBeVisible()
  expect((await state(page, app)).followUps).toEqual([])
})
