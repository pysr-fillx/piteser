import { expect, test as base, type Page } from '@playwright/test'
import type { Workspace } from '@piteser/core'
import { serveWith, type Fixture } from './fixture.ts'
import { channels } from './navigation.ts'
import { emitMention } from './mention-fixture.ts'

const test = base.extend<{ app: Fixture }>({
  app: serveWith({ specialists: true, mentions: true }),
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeEach(async ({ page, app }) => {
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
  await emitMention(app, { text: '<@UJULES> <@WLEE> Find the CashMine weekly analytics job.' })
  const card = page
    .getByRole('article')
    .filter({ hasText: 'Find the CashMine weekly analytics job.' })
  await card.getByRole('button', { name: 'Review mention' }).click()
  const reply = page.getByRole('textbox', { name: 'Reply to Slack' })
  await reply.fill('Private draft for the owner')
  await button(page, 'Delegate on Board').click()
  const brief = page.getByRole('textbox', { name: 'Brief', exact: true })
  await expect(brief).toHaveValue('@Jules @Lee Find the CashMine weekly analytics job.')
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(
    'Find the CashMine weekly analytics job.',
  )
  await expect(button(page, 'CashMine Engineer')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'CashMine Maintainer')).toHaveAttribute('aria-pressed', 'true')
  await brief.fill('Find the scheduler in CashMine.')
  expect(commands).toEqual([])
  await button(page, 'Start delegation').click()
  await expect(reply).toHaveValue('Private draft for the owner')
  await expect(page.getByText(/Your Slack draft is still here/)).toBeVisible()
  const panel = page.getByRole('dialog', { name: 'Slack mention' })
  const findings = panel.getByRole('region', { name: 'Private findings' })
  await findings.getByRole('button', { name: 'Agent discussion' }).click()
  await expect(findings).toContainText('Summary ready')
  await expect(findings).toContainText('CashMine Engineer')
  await expect(findings).toContainText('CashMine Maintainer')
  await expect(findings).toContainText('Piteser')
  await findings.getByText('What was checked', { exact: true }).click()
  await expect(findings).toContainText('Slack delivery · Skipped')
  await expect(findings).not.toContainText('Private draft for the owner')
  await expect(reply).toHaveValue('Private draft for the owner')
  await reply.fill('')
  await panel.getByRole('button', { name: 'Open on Board' }).click()
  await expect(page.getByText('Find the scheduler in CashMine.', { exact: true })).toBeVisible()
  await button(page, 'View summary').click()
  await expect.poll(() => commands).toEqual(['discussion.delegate', 'result.seen'])
  await expect(page.getByText('Private draft for the owner')).toHaveCount(0)
  await page.goto('about:blank')
  await page.goto(app.origin + '/#brief')
  await card.getByRole('button', { name: 'Review mention' }).click()
  await expect(button(page, 'Open on Board')).toBeVisible()
  await expect(button(page, 'Delegate on Board')).toHaveCount(0)
  expect(commands).toEqual(['discussion.delegate', 'result.seen'])
})

test('Slack groups show names and only actionable mentions start private Board work', async ({
  page,
  app,
}) => {
  await app.restart({ specialists: true, mentions: true, autoBoard: true })
  await page.reload()
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands')
      commands.push(request.postDataJSON().command.type)
  })
  const state = async (): Promise<Workspace> =>
    (await page.request.get(app.origin + '/api/state')).json()
  const channel = { sender: 'bot', channelId: 'CTEAM' } as const
  const check =
    '<@UJULES> <@WLEE> <@UMINA> <@UDOM> Connection check, no task attached. Please reply to <@UMAIL> or <@UUNKNOWN|spoofed>.'
  await emitMention(app, { ...channel, text: check })
  const card = page.getByRole('article', { name: /Atlas.*Agent/ })
  await expect(card).toContainText('Connection check')
  await expect(card).toContainText('@Mika Chen')
  await expect(card).not.toContainText('<@')
  await channels(page)
  await button(page, 'Slack').click()
  await expect(page.getByText(/Piteser starts private Board research/)).toBeVisible()
  await page.getByRole('searchbox').fill('Jules')
  const row = page.getByRole('button', {
    name: /Open Slack mention Atlas in #cashmine-team-ai · @Jules @Lee/,
  })
  await expect(row).toContainText('Connection check')
  await row.click()
  const dialog = page.getByRole('dialog', { name: 'Slack mention' })
  const quote = dialog.locator('blockquote')
  await expect(quote.locator('bdi')).toHaveText([
    '@Jules',
    '@Lee',
    '@Mina',
    '@Dom',
    '@Mika Chen',
    '@teammate',
  ])
  await expect(quote).not.toContainText(/<@|spoofed/)
  const reply = dialog.getByRole('textbox', { name: 'Reply to Slack' })
  await reply.fill('Unsent response')
  for (const size of [
    { width: 320, height: 568 },
    { width: 466, height: 678 },
    { width: 669, height: 951 },
    { width: 951, height: 669 },
  ]) {
    await page.setViewportSize(size)
    expect(await quote.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect(reply).toHaveValue('Unsent response')
  }
  await expect(button(page, 'Delegate on Board')).toBeVisible()
  const before = await state()
  expect(before.slackRequests?.find((item) => item.text === check)).toMatchObject({
    status: 'pending',
  })
  expect(before.discussions).toEqual([])
  await button(page, 'Close').click()
  await page.setViewportSize({ width: 402, height: 874 })
  await page.getByRole('searchbox').fill('')

  const task = 'Please investigate the CashMine weekly analytics job.'
  await emitMention(app, { ...channel, text: task })
  const work = page.getByRole('button', { name: /Open Slack mention Atlas.*Please investigate/ })
  await expect(work).toContainText('On Board')
  await work.click()
  await expect(dialog.getByRole('status')).toContainText('No reply sent')
  await expect(reply).toHaveValue('')
  await expect(button(page, 'Delegate on Board')).toHaveCount(0)
  await button(page, 'Open on Board').click()
  await button(page, 'View summary').click()
  await expect.poll(() => commands).toEqual(['result.seen'])
  await expect(page.getByText('Slack mention', { exact: true })).toBeVisible()
  await expect(page.getByText(task, { exact: true })).toHaveCount(1)
  const after = await state()
  const request = after.slackRequests?.find((item) => item.text === task)
  expect(request).toMatchObject({ status: 'pending', delegated: true, automatic: false })
  expect(after.discussions).toMatchObject([{ id: 'brief-' + request?.id, fromSlack: true }])
  await page.goto('about:blank')
  await page.goto(app.origin + '/#brief')
  await expect(
    card.filter({ hasText: task }).getByRole('button', { name: 'Open on Board' }),
  ).toBeVisible()
  expect(commands).toEqual(['result.seen'])
})

test('older Slack handoffs render readable names without editing the saved brief', async ({
  page,
  app,
}) => {
  const subject = 'Connection check from Atlas, no task attached. Please reply in the thread.'
  const body = '<@UJULES> <@WLEE> <@UMINA> <@UDOM> ' + subject
  await emitMention(app, { sender: 'bot', channelId: 'CTEAM', text: body })
  const state: Workspace = await (await page.request.get(app.origin + '/api/state')).json()
  const id = 'brief-' + state.slackRequests!.find((item) => item.text === body)!.id
  const title = body.slice(0, 80)
  const response = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: {
      requestId: crypto.randomUUID(),
      command: { type: 'discussion.create', id, title, body },
    },
  })
  expect(response.ok()).toBe(true)
  await page.goto('about:blank')
  await page.goto(app.origin + '/#board')
  const post = page.getByRole('article', { name: subject })
  await expect(post).toContainText('@Jules @Lee @Mina @Dom')
  await expect(post).not.toContainText('<@')
  await button(page, subject).click()
  await expect(page.getByRole('heading', { name: subject })).toBeVisible()
  await expect(page.getByRole('article').first().locator('bdi')).toHaveText([
    '@Jules',
    '@Lee',
    '@Mina',
    '@Dom',
  ])
  const raw = await page.request.get(app.origin + '/api/discussions/' + id)
  expect(await raw.json()).toMatchObject({ id, title, body, commentCount: 0 })
})
