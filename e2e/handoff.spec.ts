import { expect, test as base, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { emitMention } from './mention-fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeEach(async ({ page, app }) => {
  await app.restart({ specialists: true, mentions: true })
  await page.setViewportSize({ width: 402, height: 874 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
})

test('a chat proposal waits for owner review and opens one persistent private board', async ({
  page,
  app,
}) => {
  const input = page.getByRole('textbox', { name: 'Message Piteser' })
  await input.fill('Please delegate the CashMine release review')
  await button(page, 'Send message').click()
  await button(page, 'Review team').click()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('CashMine release')
  await expect(button(page, 'CashMine Engineer')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'CashMine Maintainer')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Close').click()
  await page.reload()
  await expect(button(page, 'Review team')).toBeVisible()
  const before = await (await page.request.get(app.origin + '/api/state')).json()
  expect(before.discussions).toEqual([])
  await button(page, 'Review team').click()
  await page
    .getByRole('textbox', { name: 'Brief', exact: true })
    .fill('Check rollback and report risks.')
  await button(page, 'Start delegation').click()
  await expect(button(page, 'View summary')).toBeVisible()
  await expect(page.getByText('Check rollback and report risks.', { exact: true })).toBeVisible()
  const after = await (await page.request.get(app.origin + '/api/state')).json()
  expect(after.discussions).toHaveLength(1)
  expect(after.discussions[0].commentCount).toBe(3)
  expect(after.tasks).toEqual([])
  expect(after.approvals).toEqual([])
})

test('a Slack mention becomes an editable team brief without forwarding an unsent reply', async ({
  page,
  app,
}) => {
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands')
      commands.push(request.postDataJSON().command.type)
  })
  await emitMention(app, { text: 'Find the CashMine weekly analytics job.' })
  const card = page
    .getByRole('article')
    .filter({ hasText: 'Find the CashMine weekly analytics job.' })
  await card.getByRole('button', { name: 'Review mention' }).click()
  const reply = page.getByRole('textbox', { name: 'Reply to Slack' })
  await reply.fill('Private draft for the owner')
  await button(page, 'Delegate on Board').click()
  const brief = page.getByRole('textbox', { name: 'Brief', exact: true })
  await expect(brief).toHaveValue('Find the CashMine weekly analytics job.')
  await expect(button(page, 'CashMine Engineer')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'CashMine Maintainer')).toHaveAttribute('aria-pressed', 'true')
  await brief.fill('Find the scheduler in CashMine.')
  expect(commands).toEqual([])
  await button(page, 'Start delegation').click()
  await expect(reply).toHaveValue('Private draft for the owner')
  await expect(page.getByText(/Your Slack draft is still here/)).toBeVisible()
  await reply.fill('')
  await button(page, 'Open on Board').click()
  await expect(page.getByText('Find the scheduler in CashMine.', { exact: true })).toBeVisible()
  await expect(button(page, 'View summary')).toBeVisible()
  await expect(page.getByText('Private draft for the owner')).toHaveCount(0)
  await page.goto('about:blank')
  await page.goto(app.origin + '/#brief')
  await card.getByRole('button', { name: 'Review mention' }).click()
  await expect(button(page, 'Open on Board')).toBeVisible()
  await expect(button(page, 'Delegate on Board')).toHaveCount(0)
  expect(commands).toEqual(['discussion.delegate'])
})
