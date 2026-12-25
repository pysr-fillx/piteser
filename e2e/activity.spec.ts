import { expect, test as base, type Page } from '@playwright/test'
import { promptLimit, type Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser' })
const state = async (page: Page, app: Fixture): Promise<Workspace> =>
  (await page.request.get(app.origin + '/api/state')).json()

test.beforeEach(async ({ page, app }) => {
  await app.restart({ pastChats: 'sample' })
  await page.setViewportSize({ width: 402, height: 874 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
})

test('channel updates leave private work intact and discussing one requires a new, explicit web send', async ({
  page,
  app,
}) => {
  const draft = 'Prepare a private launch plan'
  const chats = page.getByRole('region', { name: 'Recent private chats' })
  const before = await chats.innerText()
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(new URL(req.url()).pathname)
  })
  await editor(page).fill(draft)
  // Reconnect to the same database after the test bot ingests two messages.
  await app.restart({ channelFiles: '1' })
  await expect(button(page, 'Channel activity')).toBeVisible({ timeout: 15000 })
  await expect(editor(page)).toHaveValue(draft)
  expect(await chats.innerText()).toBe(before)
  const prior = (await state(page, app)).threads.filter((item) => item.source !== 'web')
  expect(prior.map((item) => item.source).sort()).toEqual(['slack', 'telegram'])
  await button(page, 'Switch work').click()
  const history = page.getByRole('complementary', { name: 'Private chats' })
  await expect(history).not.toContainText('check-in')
  await expect(button(page, 'Open chat product')).toBeVisible()
  await button(page, 'Activity').click()
  const telegram = button(page, 'Open Telegram activity Telegram check-in')
  const slack = button(page, 'Open Slack activity Slack check-in')
  await expect(telegram).toBeVisible()
  await button(page, 'Slack').click()
  await expect(telegram).toHaveCount(0)
  await expect(slack).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Search activity' })
  await search.fill('not in this channel')
  await expect(page.getByText('No matching exchanges.')).toBeVisible()
  await search.blur()
  await page.setViewportSize({ width: 568, height: 320 })
  await expect(button(page, 'Briefing')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Slack')).toBeInViewport({ ratio: 1 })
  await expect(page.getByText('No matching exchanges.')).toBeInViewport()
  await search.clear()
  await slack.click()
  await expect(button(page, 'Back to activity')).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 402, height: 874 })
  await expect(page.getByRole('article')).toContainText('Slack check-in')
  await expect(editor(page)).toHaveCount(0)
  await expect(button(page, 'Send message')).toHaveCount(0)
  await button(page, 'Discuss privately').click()
  await expect(page.getByRole('dialog')).toContainText('Slack check-in')
  await button(page, 'Cancel').click()
  await button(page, 'Briefing').click()
  await expect(editor(page)).toHaveValue(draft)
  await button(page, 'Channel activity').click()
  await slack.click()
  await button(page, 'Discuss privately').click()
  await button(page, 'Add to draft').click()
  await expect(editor(page)).toHaveValue(/^Prepare a private launch plan[\s\S]*Slack check-in/)
  expect(writes).toEqual([])
  const sent = page.waitForRequest(app.origin + '/api/agent')
  await editor(page).fill('A new private question')
  await button(page, 'Send message').click()
  const input = (await sent).postDataJSON()
  expect(prior.some((item) => item.id === input.threadId)).toBe(false)
  expect(input.forwardedProps.botId).toBe('piteser')
  await expect(button(page, 'Copy reply')).toBeVisible()
  const after = (await state(page, app)).threads
  expect(after.filter((item) => item.source !== 'web')).toEqual(prior)
  expect(after.find((item) => item.id === input.threadId)?.source).toBe('web')
  expect(writes).toEqual(['/api/agent'])
})

test('a follow-up becomes the activity subject and its multiline draft fits the composer', async ({
  page,
  app,
}) => {
  await app.restart({ channelFiles: 'followup' })
  const activity = button(page, 'Channel activity')
  await expect(activity).toContainText('New invoice due now', { timeout: 15000 })
  await activity.click()
  const search = page.getByRole('searchbox', { name: 'Search activity' })
  const row = page.getByRole('button', { name: /^Open Slack activity New invoice due now/ })
  await search.fill('invoice')
  await expect(row).toBeVisible()
  await search.fill('Slack check-in')
  await row.click()
  await expect(page.getByRole('article')).toHaveCount(2)
  await button(page, 'Discuss privately').click()
  await expect(editor(page)).toHaveValue(/New invoice due now[\s\S]*…\n\nPiteser\n> y[\s\S]*…$/)
  expect((await editor(page).inputValue()).length).toBeLessThan(promptLimit)
  await button(page, 'Send message').click()
  await expect(button(page, 'Copy reply')).toBeVisible()
  const channels = (await state(page, app)).threads.filter((item) => item.source !== 'web')
  expect(channels).toHaveLength(2)
})

test('an older channel draft reopens as history and can only resume in a private composer', async ({
  page,
  app,
}) => {
  await app.restart({ channelFiles: '1' })
  await expect(button(page, 'Channel activity')).toBeVisible({ timeout: 15000 })
  const item = (await state(page, app)).threads.find((thread) => thread.source === 'telegram')!
  await page.evaluate((id) => {
    sessionStorage.setItem('thread', id)
    sessionStorage.setItem('view', 'chat')
    sessionStorage.setItem(
      'piteser:update-drafts',
      JSON.stringify({ expires: Date.now() + 60000, drafts: { [id]: 'Do not post this' } }),
    )
  }, item.id)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Telegram history' })).toBeVisible()
  await expect(editor(page)).toHaveCount(0)
  await button(page, 'Resume privately').click()
  await expect(editor(page)).toHaveValue('Do not post this')
  expect(await page.evaluate(() => sessionStorage.getItem('thread'))).toBe('')
  await button(page, 'Back to chats').click()
  await expect(button(page, 'Resume draft with Piteser')).toContainText('Do not post this')
  await button(page, 'Activity').click()
  await button(page, 'Open Telegram activity Telegram check-in').click()
  await expect(button(page, 'Resume privately')).toHaveCount(0)
  await button(page, 'Back to activity').click()
  await page.reload()
  await expect(button(page, 'Open Telegram activity Telegram check-in')).toBeVisible()
})

test('the briefing is the home for legacy Rooms and preserves its draft across folding and updates', async ({
  page,
}) => {
  await page.evaluate(() => sessionStorage.setItem('view', 'rooms'))
  await page.reload()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
  const prompt = 'Keep this draft through display changes'
  await editor(page).fill(prompt)
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [466, 678],
    [669, 951],
    [951, 669],
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(button(page, 'New chat')).toBeInViewport({ ratio: 1 })
    const label = button(page, 'Switch work').getByText('Piteser', { exact: true })
    await expect
      .poll(() => label.evaluate((node) => node.scrollWidth <= node.clientWidth))
      .toBe(true)
    await expect(editor(page)).toHaveValue(prompt)
    await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() => page.evaluate(() => document.body.scrollWidth))
      .toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px'
  })
  await expect(button(page, 'New chat')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Switch work')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
  for (const node of [page.locator('.brief-header'), page.locator('.brief-stage')]) {
    await expect
      .poll(() => node.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.dispatchEvent(new Event('piteser:reload')))
  await page.reload()
  await expect(editor(page)).toHaveValue(prompt)
  await button(page, 'Switch work').click()
  await button(page, 'Open chat product').click()
  await expect(editor(page)).toHaveValue('')
  await editor(page).fill('Only in this chat')
  await button(page, 'Briefing').click()
  await expect(editor(page)).toHaveValue(prompt)
  await page
    .getByRole('region', { name: 'Recent private chats' })
    .getByRole('button', { name: /product/ })
    .click()
  await expect(editor(page)).toHaveValue('Only in this chat')
})
