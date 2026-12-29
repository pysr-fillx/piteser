import { expect, test as base, type Page } from '@playwright/test'
import type { SlackCommand, Workspace } from '@piteser/core'
import { serveWith, type Fixture } from './fixture.ts'
import { emitMention } from './mention-fixture.ts'
import { channels } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({
  app: serveWith({
    mentions: true,
    specialists: true,
    decisions: true,
    autoBoard: true,
    monitoring: true,
  }),
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function state(page: Page, app: Fixture): Promise<Workspace> {
  const response = await page.request.get(app.origin + '/api/state')
  expect(response.ok()).toBe(true)
  return response.json()
}

test.beforeEach(async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => {
    Object.defineProperties(navigator, {
      standalone: { value: true },
      platform: { value: 'MacIntel' },
      maxTouchPoints: { value: 5 },
    })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  await channels(page)
  await button(page, 'Slack').click()
})

test('Slack follow-ups require an explicit choice independent of workspace replies', async ({
  page,
  app,
}) => {
  const control = button(page, 'Slack follow-ups')
  await expect(control).toContainText('Off')
  await control.click()
  const settings = page.getByRole('dialog', { name: 'Slack follow-ups' })
  await expect(settings).toContainText('including private channels')
  await expect(settings).toContainText('You approve each reply')
  // WebKit can bypass page.route once the installed worker controls the page.
  await page.evaluate(() => {
    const request = window.fetch.bind(window)
    window.fetch = async (...args) => {
      if (args[0] === '/api/commands') {
        window.fetch = request
        return new Response(null, { status: 503 })
      }
      return request(...args)
    }
  })
  await button(page, 'Enable follow-ups').click()
  await expect(settings.getByRole('alert')).toContainText('Couldn’t confirm')
  expect((await state(page, app)).slackMonitoring?.enabled).toBe(false)
  await button(page, 'Enable follow-ups').click()
  await expect(button(page, 'Turn off follow-ups')).toBeVisible()
  await expect(settings.getByRole('alert')).toHaveCount(0)
  await button(page, 'Close').click()
  await expect(control).toContainText('1 channel')
  expect((await state(page, app)).slackWorkspaceReplies).toBeFalsy()
  await control.click()
  await button(page, 'Turn off follow-ups').click()
  await button(page, 'Close').click()
  await expect(control).toContainText('Off')
  expect((await state(page, app)).slackMonitoring?.enabled).toBe(false)
})

test('a recovered owner tag shows thread context and private Board work without sending', async ({
  page,
  app,
}) => {
  await button(page, 'Slack follow-ups').click()
  await button(page, 'Enable follow-ups').click()
  await expect(button(page, 'Turn off follow-ups')).toBeVisible()
  await button(page, 'Close').click()
  await button(page, 'Automatic replies').click()
  await button(page, 'Enable workspace replies').click()
  await expect(button(page, 'Turn off workspace replies')).toBeVisible()
  await button(page, 'Close').click()
  const sent: SlackCommand[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands') sent.push(request.postDataJSON().command)
  })
  await emitMention(app, {
    sender: 'bot',
    channelId: 'CTEAM',
    threadTs: '1790000000.999999',
    observed: 'owner',
    recovered: true,
    text: '<@UOWNER> *A4 follow-up* Please investigate the CashMine backend with Piteser.',
    followupContext: '<@UJULES> The earlier inventory needs a second look.',
  })
  await page.getByLabel('Search activity').fill('tagged you')
  const row = page.getByRole('button', { name: /Open Slack follow-up Atlas/ })
  await expect(row).toContainText('Recovered · Tagged you')
  await expect(row).toContainText('@Owner A4 follow-up')
  await expect(row).toContainText('Needs review · On Board')
  await button(page, 'Back to inbox').click()
  await page.setViewportSize({ width: 951, height: 669 })
  const card = page.getByRole('article', { name: /Atlas/ })
  await expect(card).toContainText('Recovered · Tagged you')
  await button(page, 'Review follow-up').click()
  const dialog = page.getByRole('dialog', { name: 'Slack follow-up' })
  await expect(dialog).toContainText('You approve any reply to Slack.')
  await expect(dialog.getByRole('button', { name: 'Automatic replies' })).toHaveCount(0)
  await expect(dialog.getByRole('region', { name: 'Private findings' })).toContainText(
    'Summary ready',
  )
  const context = dialog.getByText(/The earlier inventory/)
  await expect(context).toBeHidden()
  await dialog.getByText('Earlier in this thread').click()
  await expect(context).toBeVisible()
  await expect(context).not.toContainText('<@')
  await page.setViewportSize({ width: 320, height: 568 })
  const reply = dialog.getByRole('textbox', { name: 'Reply to Slack' })
  await expect(reply).toHaveValue('')
  await button(page, 'Use suggested reply').click()
  await expect(reply).toHaveValue('GET /user/demo returns the account status.')
  await expect(button(page, 'Send to Slack')).toHaveCount(0)
  await reply.fill('This draft needs approval.')
  await button(page, 'Review reply').click()
  await expect(button(page, 'Send to Slack')).toBeVisible()
  await expect(dialog).not.toContainText('The earlier inventory')
  await expect(dialog).toContainText('This draft needs approval.')
  expect(sent).toEqual([])
  const latest = (await state(page, app)).slackRequests?.find(
    (request) => request.observed === 'owner',
  )
  expect(latest).toMatchObject({ status: 'pending', automatic: false, recovered: true })
})

test('the owner can delegate a misclassified update from Handled without sending to Slack', async ({
  page,
  app,
}) => {
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands')
      commands.push(request.postDataJSON().command.type)
  })
  const text = 'Thanks for the update. Can we check CashMine pricing too?'
  await emitMention(app, {
    sender: 'bot',
    channelId: 'CTEAM',
    observed: 'thread',
    reviewOnly: true,
    researchOnly: true,
    text,
  })
  await expect(page.getByRole('button', { name: /Open Slack follow-up Atlas/ })).toContainText(
    'Handled',
  )
  await button(page, 'Back to inbox').click()
  await expect(button(page, 'Review follow-up')).toHaveCount(0)
  await button(page, 'Handled').click()
  await page.getByRole('button').filter({ hasText: text }).click()
  await expect(page.getByRole('textbox', { name: 'Reply to Slack' })).toBeEditable()
  await button(page, 'Delegate on Board').click()
  await expect(page.getByRole('textbox', { name: 'Brief', exact: true })).toHaveValue(text)
  expect(commands).toEqual([])
  await button(page, 'Start delegation').click()
  await button(page, 'View summary').click()
  await expect.poll(() => commands).toEqual(['discussion.delegate', 'result.seen'])
  const current = await state(page, app)
  expect(current.discussions).toHaveLength(1)
  expect(current.slackRequests?.find((request) => request.observed === 'thread')).toMatchObject({
    status: 'pending',
    intent: 'ignore',
    automatic: false,
  })
})
