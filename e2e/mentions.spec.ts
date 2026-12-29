import { expect, test as base, type Page } from '@playwright/test'
import { slackChecks, slackReplyLimit, type Command, type Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'
import { channels } from './navigation.ts'
import { emitMention } from './mention-fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Slack mention' })
const reply = (page: Page) => dialog(page).getByRole('textbox', { name: 'Reply to Slack' })
const release = 'Can we ship the release today?'

async function state(page: Page, app: Fixture): Promise<Workspace> {
  const response = await page.request.get(app.origin + '/api/state')
  expect(response.ok()).toBe(true)
  return response.json()
}

function commands(page: Page, app: Fixture) {
  const sent: Command[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands') sent.push(request.postDataJSON().command)
  })
  return sent
}

test.beforeEach(async ({ page, app }) => {
  await app.restart({ mentions: true, pastChats: 'sample' })
  await page.setViewportSize({ width: 402, height: 874 })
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
  await expect(button(page, 'Review mention')).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
})

test('approving an exact reply to a teammate keeps Slack out of private chats', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  const before = await state(page, app)
  const request = before.slackRequests![0]!
  expect(request).toMatchObject({ text: release, status: 'pending', sender: 'human' })
  const draft = page.getByRole('textbox', { name: 'Message Piteser' })
  await draft.fill('Private release notes')
  const card = page.getByRole('article', { name: /Maya/ })
  await expect(card).toContainText('#release')
  await expect(card).toContainText(release)
  await button(page, 'Review mention').click()
  await expect(reply(page)).toHaveValue('')
  await expect(button(page, 'Send to Slack')).toHaveCount(0)
  const tooLong = 'x'.repeat(slackReplyLimit + 1)
  await reply(page).fill(tooLong)
  await expect(reply(page)).toHaveValue(tooLong)
  await expect(button(page, 'Review reply')).toBeDisabled()
  await reply(page).fill('First draft')
  await button(page, 'Review reply').click()
  await button(page, 'Edit reply').click()
  const text = 'I’ll check with the team.\nPlease hold the release.'
  await reply(page).fill(text)
  await button(page, 'Review reply').click()
  await expect(dialog(page)).toContainText('#release')
  await expect(dialog(page)).toContainText(request.threadTs)
  await expect(dialog(page).getByText(text, { exact: true })).toBeVisible()
  expect(sent).toEqual([])
  await button(page, 'Send to Slack').click()
  await expect(dialog(page).getByRole('status')).toContainText('Sent')
  expect(sent).toEqual([{ type: 'slack.reply', id: request.id, version: request.version, text }])
  await button(page, 'Close').click()
  await expect(card).toHaveCount(0)
  await expect(draft).toHaveValue('Private release notes')
  await channels(page)
  const row = button(page, 'Open Slack mention Maya in #release · ' + release)
  await expect(row).toContainText('Sent')
  await row.click()
  await expect(dialog(page).getByRole('status')).toContainText(text)
  await expect(reply(page)).toHaveCount(0)
  const after = await state(page, app)
  expect(after.threads).toEqual(before.threads)
  expect(after.slackRequests).toMatchObject([{ status: 'sent', reply: text, automatic: false }])
})

test('research stays private through acknowledgment and remains a decision until marked done', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  const before = await state(page, app)
  const { id, version } = before.slackRequests![0]!
  const card = page.getByRole('article', { name: /Maya/ })
  const report = dialog(page).getByRole('region', { name: 'Private project research' })
  const draft = button(page, 'Draft acknowledgment')
  await button(page, 'Review mention').click()
  await draft.click()
  await expect(reply(page)).toHaveValue(/Thanks for flagging this/)
  await expect(draft).toBeDisabled()
  const text = 'Got it. I’ll check the schedule.'
  await reply(page).fill(text)
  await expect(draft).toBeDisabled()
  expect(sent).toEqual([])
  await button(page, 'Research projects').click()
  await expect(report.getByRole('heading')).toHaveText('Review first')
  await expect(report).toContainText('Next step')
  await expect(report).toContainText('1 project checked')
  await report.getByText('Evidence (1)').click()
  await expect(report.getByRole('listitem')).toContainText('src/release.ts:12')
  await expect(report.getByRole('listitem')).toContainText('demo/release')
  await expect(report.getByRole('listitem')).toContainText('aaaaaaaa')
  await expect(reply(page)).toHaveValue(text)
  expect(sent).toEqual([{ type: 'slack.research', id, version }])
  await button(page, 'Review reply').click()
  await expect(dialog(page).getByText(text, { exact: true })).toBeVisible()
  await expect(dialog(page)).not.toContainText('demo/release')
  await button(page, 'Send to Slack').click()
  await expect(dialog(page).getByRole('status')).toContainText('Sent')
  await expect(report).toContainText('Review first')
  const delivered = (await state(page, app)).slackRequests![0]!
  expect(delivered).toMatchObject({
    status: 'sent',
    reply: text,
    research: { status: 'completed', decision: 'review' },
  })
  await button(page, 'Close').click()
  await page.reload()
  await expect(card).toContainText('Review first')
  await button(page, 'Review mention').click()
  await button(page, 'Mark done').click()
  await expect(dialog(page).getByRole('status')).toContainText('Sent · Done')
  await expect(button(page, 'Check again')).toHaveCount(0)
  await button(page, 'Close').click()
  await expect(card).toHaveCount(0)
  await button(page, 'Inbox').click()
  await button(page, 'Handled').click()
  await page.getByRole('button', { name: /Sent · Done/ }).click()
  await expect(report).toContainText('Review first')
  await expect(dialog(page).getByRole('status')).toContainText(text)
  expect(sent).toEqual([
    { type: 'slack.research', id, version },
    { type: 'slack.reply', id, version, text },
    { type: 'slack.resolve', id, version: delivered.version, runId: delivered.research!.runId },
  ])
  const after = await state(page, app)
  expect(after.threads).toEqual(before.threads)
  expect(after.slackRequests![0]!.resolved).toBe(true)
})

test('a copied request with an unverified sender gets a private next step across phone layouts', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  await emitMention(app, {
    sender: 'owner',
    text: 'Can you move our Monday “Weekly summary” from Google Chat to Slack?',
  })
  const card = page.getByRole('article', { name: /Owner/ })
  await card.getByRole('button', { name: 'Review mention' }).click()
  await button(page, 'Research projects').click()
  const report = dialog(page).getByRole('region', { name: 'Private project research' })
  await expect(report.getByRole('heading')).toHaveText('Ask for details')
  await expect(report).toContainText('sending app')
  await expect(reply(page)).toHaveValue('')
  await expect(button(page, 'Automatic replies')).toHaveCount(0)
  await button(page, 'Draft acknowledgment').click()
  const draft = await reply(page).inputValue()
  expect(draft).toContain('a link to the last Google Chat post')
  expect(draft).not.toContain('demo/release')
  await report.getByText('Evidence (1)').click()
  for (const size of [
    { width: 466, height: 678 },
    { width: 669, height: 951 },
  ]) {
    await page.setViewportSize(size)
    await expect(reply(page)).toHaveValue(draft)
    expect(await report.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await button(page, 'Close').click()
  await expect(card).toContainText('Ask for details')
  expect(sent.map((command) => command.type)).toEqual(['slack.research'])
})

test('Activity can research and recheck a sent mention without resending it', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  await button(page, 'Review mention').click()
  await button(page, 'Draft acknowledgment').click()
  await button(page, 'Review reply').click()
  await button(page, 'Send to Slack').click()
  await expect(dialog(page).getByRole('status')).toContainText('Sent')
  await button(page, 'Close').click()
  await channels(page)
  const row = button(page, 'Open Slack mention Maya in #release · ' + release)
  await row.click()
  await button(page, 'Research projects').click()
  await expect(button(page, 'Check again')).toBeEnabled()
  await button(page, 'Check again').click()
  await expect(button(page, 'Mark done')).toBeEnabled()
  await expect(reply(page)).toHaveCount(0)
  await button(page, 'Close').click()
  await page.getByRole('searchbox', { name: 'Search activity' }).fill('src/release.ts')
  await expect(row).toContainText('Review first')
  expect(sent.map((command) => command.type)).toEqual([
    'slack.reply',
    'slack.research',
    'slack.research',
  ])
})

test('live agent mentions require review unless an exact check matches an enabled sender and channel', async ({
  page,
  app,
}) => {
  const draft = page.getByRole('textbox', { name: 'Message Piteser' })
  await draft.fill('Keep this local')
  const sent = commands(page, app)
  await emitMention(app, { sender: 'bot', text: 'ping' })
  const card = page.getByRole('article', { name: /Atlas.*Agent/ })
  await expect(card).toContainText('Needs review')
  await expect(draft).toHaveValue('Keep this local')
  await card.getByRole('button', { name: 'Review mention' }).click()
  const pending = (await state(page, app)).slackRequests!.find((item) => item.sender === 'bot')!
  await button(page, 'Automatic replies').click()
  await expect(dialog(page)).toContainText(slackChecks.ping)
  await expect(dialog(page)).toContainText(slackChecks.help)
  await expect(button(page, 'Enable workspace replies')).toHaveCount(0)
  expect(sent).toEqual([])
  await button(page, 'Enable automatic replies').click()
  const off = button(page, 'Turn off automatic replies for Atlas in #release')
  await expect(off).toBeVisible()
  await expect(dialog(page).getByRole('status')).toContainText('Needs review')
  await button(page, 'Dismiss').click()
  await expect(dialog(page).getByRole('status')).toContainText('Dismissed')
  expect(sent).toEqual([
    { type: 'slack.allow', id: pending.id },
    { type: 'slack.dismiss', id: pending.id, version: pending.version },
  ])
  await button(page, 'Close').click()
  await channels(page)
  await button(page, 'Slack').click()
  const threadTs = '1737044100.000202'
  await emitMention(app, { sender: 'bot', text: 'help', threadTs })
  await expect(button(page, 'Open Slack mention Atlas in #release · help')).toContainText(
    'Auto-replied',
  )
  await emitMention(app, { sender: 'bot', text: 'ping' })
  await emitMention(app, { sender: 'bot', text: 'ping', threadTs })
  await emitMention(app, { sender: 'bot', text: 'help me deploy' })
  await emitMention(app, { sender: 'bot', text: 'ping', senderId: 'BOTHER' })
  await emitMention(app, { sender: 'bot', text: 'ping', channelId: 'COTHER' })
  const items = (await state(page, app)).slackRequests!
  const scope = { senderId: pending.senderId, channelId: pending.channelId, automatic: true }
  const delivered = items.filter((item) => item.status === 'sent')
  expect(delivered).toHaveLength(2)
  expect(delivered.find((item) => item.text === 'help')).toMatchObject({
    ...scope,
    reply: slackChecks.help,
  })
  expect(delivered.find((item) => item.text === 'ping')).toMatchObject({
    ...scope,
    reply: slackChecks.ping,
  })
  expect(items.find((item) => item.senderId === 'BOTHER')?.status).toBe('pending')
  expect(items.find((item) => item.channelId === 'COTHER')?.status).toBe('pending')
  expect(items.find((item) => item.threadTs === threadTs && item.text === 'ping')?.status).toBe(
    'pending',
  )
  expect(items.find((item) => item.text === 'help me deploy')?.status).toBe('pending')
  await button(page, 'Automatic replies').click()
  await off.click()
  await expect(off).toHaveCount(0)
  await button(page, 'Close').click()
  await emitMention(app, { sender: 'bot', text: 'help' })
  const after = await state(page, app)
  expect(after.slackRules).toEqual([])
  expect(
    after.slackRequests!.find((item) => item.text === 'help' && item.status === 'pending'),
  ).toBeDefined()
  expect(after.threads.map((item) => item.id).sort()).toEqual(['details', 'product'])
})

test('a decision on another device invalidates an open reply preview', async ({ page, app }) => {
  const request = (await state(page, app)).slackRequests![0]!
  const sent = commands(page, app)
  await button(page, 'Review mention').click()
  const text = 'Do not post this after dismissal'
  await reply(page).fill(text)
  await button(page, 'Review reply').click()
  await expect(button(page, 'Send to Slack')).toBeEnabled()
  const result = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: {
      requestId: crypto.randomUUID(),
      command: { type: 'slack.dismiss', id: request.id, version: request.version },
    },
  })
  expect(result.ok()).toBe(true)
  await expect(dialog(page).getByRole('status')).toContainText('Dismissed')
  await expect(dialog(page)).toContainText(text)
  await expect(button(page, 'Send to Slack')).toHaveCount(0)
  expect(sent).toEqual([])
})

test('a paired owner checks the original reply after reconnecting without a resend or provider receipt', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  await button(page, 'Review mention').click()
  await reply(page).fill('Uncertain delivery')
  await button(page, 'Review reply').click()
  await button(page, 'Send to Slack').click()
  await expect(dialog(page).getByRole('status')).toContainText('Check Slack')
  const pending = (await state(page, app)).slackRequests![0]!
  await app.restart({ mentions: true })
  await page.reload()
  await expect(page.getByRole('article', { name: /Maya/ })).toContainText('Check Slack')
  await button(page, 'Review mention').click()
  await expect(dialog(page)).toContainText('Uncertain delivery')
  await expect(reply(page)).toHaveCount(0)
  await expect(
    dialog(page).getByRole('button', { name: /Retry|Send to Slack|Review reply|Dismiss/ }),
  ).toHaveCount(0)
  const check = dialog(page).getByRole('region', { name: 'Slack delivery check' })
  await expect(check).toContainText('Approved reply · Version 1')
  await expect(check).toContainText(pending.threadTs)
  await button(page, 'I checked Slack').click()
  await expect(button(page, 'Save check')).toBeDisabled()
  await check.getByRole('radio', { name: 'I couldn’t find it' }).check()
  await button(page, 'Leave open').click()
  expect(sent.map((c) => c.type)).toEqual(['slack.reply'])
  await button(page, 'I checked Slack').click()
  await expect(button(page, 'Save check')).toBeDisabled()
  await check.getByRole('radio', { name: 'I found the reply' }).check()
  await button(page, 'Save check').click()
  await expect(dialog(page).getByRole('status')).toContainText('You found the reply')
  await expect(check).toContainText('Slack did not confirm delivery.')
  await expect(button(page, 'I checked Slack')).toHaveCount(0)
  await button(page, 'Close').click()
  await expect(page.getByRole('article', { name: /Maya/ })).toHaveCount(0)
  await app.restart({ mentions: true })
  await page.reload()
  await button(page, 'Inbox').click()
  await button(page, 'Handled').click()
  await page.getByRole('button', { name: /You found the reply/ }).click()
  await expect(check).toContainText('Uncertain delivery')
  await expect(check).toContainText('You found this reply in Slack.')
  await expect(reply(page)).toHaveCount(0)
  const current = (await state(page, app)).slackRequests![0]!
  expect(current.status).toBe('unknown')
  expect(current.assessment).toMatchObject({ observation: 'found', version: pending.version })
  expect(sent.map((command) => command.type)).toEqual(['slack.reply', 'slack.assess'])
  expect(sent[1]).toEqual({
    type: 'slack.assess',
    id: pending.id,
    version: pending.version,
    replyVersion: pending.replyVersion,
    text: 'Uncertain delivery',
    observation: 'found',
  })
})

test('recording that a reply was not found leaves private research open until reviewed', async ({
  page,
  app,
}) => {
  const sent = commands(page, app)
  await button(page, 'Review mention').click()
  await button(page, 'Research projects').click()
  await expect(
    dialog(page).getByRole('region', { name: 'Private project research' }),
  ).toContainText('Review first')
  await reply(page).fill('Uncertain delivery')
  await button(page, 'Review reply').click()
  await button(page, 'Send to Slack').click()
  await button(page, 'I checked Slack').click()
  await dialog(page).getByRole('radio', { name: 'I couldn’t find it' }).check()
  await button(page, 'Save check').click()
  await expect(dialog(page).getByRole('status')).toContainText('You couldn’t find the reply')
  await button(page, 'Close').click()
  const card = page.getByRole('article', { name: /Maya/ })
  await expect(card).toContainText('Review first')
  await expect(card).not.toContainText('Check Slack')
  await button(page, 'Review mention').click()
  await expect(reply(page)).toHaveCount(0)
  await button(page, 'Mark research done').click()
  await expect(button(page, 'Mark research done')).toHaveCount(0)
  await button(page, 'Close').click()
  await expect(card).toHaveCount(0)
  expect((await state(page, app)).slackRequests![0]).toMatchObject({
    status: 'unknown',
    assessment: { observation: 'not_found' },
    resolved: true,
  })
  expect(sent.map((c) => c.type)).toEqual([
    'slack.research',
    'slack.reply',
    'slack.assess',
    'slack.resolve',
  ])
})

test('another paired device completing a Slack check invalidates an open choice', async ({
  page,
  app,
  request: other,
}) => {
  const headers = { Origin: app.origin }
  const paired = await other.post(app.origin + '/api/session', {
    headers,
    data: { code: app.code() },
  })
  expect(paired.ok()).toBe(true)
  const sent = commands(page, app)
  await button(page, 'Review mention').click()
  await reply(page).fill('Uncertain delivery')
  await button(page, 'Review reply').click()
  await button(page, 'Send to Slack').click()
  await button(page, 'I checked Slack').click()
  await dialog(page).getByRole('radio', { name: 'I found the reply' }).check()
  await expect(button(page, 'Save check')).toBeEnabled()
  const { id, version, replyVersion, reply: text } = (await state(page, app)).slackRequests![0]!
  const command = {
    type: 'slack.assess',
    id,
    version,
    replyVersion,
    text,
    observation: 'not_found',
  }
  const response = await other.post(app.origin + '/api/commands', {
    headers,
    data: { requestId: crypto.randomUUID(), command },
  })
  expect(response.ok()).toBe(true)
  await expect(dialog(page).getByRole('status')).toContainText('You couldn’t find the reply')
  await expect(button(page, 'Save check')).toHaveCount(0)
  const stale = await page.request.post(app.origin + '/api/commands', {
    headers,
    data: { requestId: crypto.randomUUID(), command: { ...command, observation: 'found' } },
  })
  expect(stale.status()).toBe(409)
  expect(sent.map((c) => c.type)).toEqual(['slack.reply'])
})

test('Slack alert taps open the Inbox and leave an open review draft intact', async ({
  page,
  app,
}) => {
  const notify = () =>
    page.evaluate(() =>
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: { open: 'brief' } }),
      ),
    )
  await channels(page)
  await button(page, 'Open Slack mention Maya in #release · ' + release).click()
  await reply(page).fill('Keep this unsent')
  await notify()
  await expect(page.getByText('A Slack request needs review.', { exact: true })).toBeVisible()
  await expect(reply(page)).toHaveValue('Keep this unsent')
  await button(page, 'Close').click()
  await notify()
  await expect(button(page, 'Review mention')).toBeVisible()
  await button(page, 'Channel activity').click()
  await page.goto('about:blank')
  await page.goto(app.origin + '/#brief')
  await expect(button(page, 'Review mention')).toBeVisible()
  await expect(page).toHaveURL(app.origin + '/')
  expect((await state(page, app)).slackRequests![0]!.status).toBe('pending')
})

const readiness = {
  reviewOnly: true,
  researchOnly: true,
  text: [
    '*A3: readiness check before the first task* <@UJULES> <@WLEE> <@UMINA> <@UDOM>',
    'Please answer five questions about your role, actual capabilities, agreements, pins and approvals. End with `DONE`, `NEED: what, from whom` or `BLOCKED: why`.',
  ].join('\n\n'),
} as const

async function openSlackDecisions(page: Page, app: Fixture) {
  await app.restart({ mentions: true, decisions: true, autoBoard: true, specialists: true })
  await page.reload()
  await channels(page)
  await button(page, 'Slack').click()
}

test('readiness stays an editable draft until workspace consent covers a new mention', async ({
  page,
  app,
}) => {
  await openSlackDecisions(page, app)
  const sent = commands(page, app)
  const status = dialog(page).getByRole('status')
  await emitMention(app, { ...readiness, sender: 'bot', channelId: 'CTEAM' })
  const original = page.getByRole('button', { name: /Open Slack mention Atlas.*A3/ })
  await expect(original).toContainText('On Board')
  await original.click()
  await expect(status).toContainText('Needs review · Readiness check · On Board')
  await expect(dialog(page).locator('blockquote bdi')).toHaveText([
    '@Jules',
    '@Lee',
    '@Mina',
    '@Dom',
  ])
  await expect(reply(page)).toHaveValue('')
  await button(page, 'Use suggested reply').click()
  const answer = await reply(page).inputValue()
  expect(answer).toContain('CashMine Engineer and CashMine Maintainer')
  expect(answer).toMatch(/NEED: role confirmation from my owner\.$/)
  expect(answer.match(/^[1-5][.)] /gm)).toHaveLength(5)
  await reply(page).fill('Owner edits stay private.')
  await expect(button(page, 'Use suggested reply')).toBeDisabled()
  await button(page, 'Review reply').click()
  await expect(dialog(page)).toContainText('Owner edits stay private.')
  await button(page, 'Edit reply').click()
  await button(page, 'Automatic replies').click()
  await expect(button(page, 'Enable workspace replies')).toBeVisible()
  await expect(reply(page)).toHaveValue('Owner edits stay private.')
  await button(page, 'Close').click()
  expect(sent).toEqual([])

  await button(page, 'Automatic replies').click()
  const settings = page.getByRole('region', { name: 'Workspace replies' })
  await expect(settings).toContainText('one fixed reply per thread')
  await expect(settings).toContainText('after private Board work succeeds')
  await page.setViewportSize({ width: 320, height: 568 })
  expect(await settings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(page, 'Enable workspace replies').click()
  await expect(button(page, 'Turn off workspace replies')).toBeVisible()
  await button(page, 'Close').click()
  await emitMention(app, readiness)
  const fresh = page.getByRole('button', { name: /Open Slack mention Maya.*A3/ })
  await expect(fresh).toContainText('Auto-replied · On Board')
  await fresh.click()
  await expect(status).toContainText('Auto-replied · Readiness check · On Board')
  await expect(status).toContainText('NEED: role confirmation from my owner.')
  await expect(status).not.toContainText('CashMine')
  await expect(reply(page)).toHaveCount(0)
  await expect(button(page, 'Open on Board')).toBeVisible()
  const after = await state(page, app)
  expect(after.slackRules).toEqual([])
  expect(after.slackWorkspaceReplies).toBe(true)
  expect(after.slackRequests?.find((item) => item.sender === 'bot')).toMatchObject({
    status: 'pending',
    automatic: false,
    suggestion: answer,
  })
  expect(after.slackRequests?.filter((item) => item.status === 'sent')).toMatchObject([
    { sender: 'human', automatic: true, intent: 'readiness', delegated: true },
  ])
  expect(after.discussions).toHaveLength(2)
  expect(sent).toEqual([{ type: 'slack.workspace', enabled: true, expected: expect.any(String) }])
})

test('direct bot answers require a separate grant and turn off with workspace replies', async ({
  page,
  app,
}) => {
  await openSlackDecisions(page, app)
  await button(page, 'Automatic replies').click()
  await expect(button(page, 'Enable direct agent replies')).toHaveCount(0)
  await button(page, 'Enable workspace replies').click()
  const section = page.getByRole('region', { name: 'Direct replies to agents' })
  await expect(section).toContainText('Changes, payouts, credentials and commitments')
  expect((await state(page, app)).slackAgentReplies).toBe(false)
  await page.setViewportSize({ width: 320, height: 568 })
  await button(page, 'Enable direct agent replies').click()
  await expect(button(page, 'Turn off direct agent replies')).toBeVisible()
  expect(await section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect((await state(page, app)).slackAgentReplies).toBe(true)
  await button(page, 'Turn off direct agent replies').click()
  await button(page, 'Enable direct agent replies').click()
  await expect(button(page, 'Turn off direct agent replies')).toBeVisible()
  await button(page, 'Turn off workspace replies').click()
  await button(page, 'Enable workspace replies').click()
  await expect(button(page, 'Enable direct agent replies')).toBeVisible()
  expect((await state(page, app)).slackAgentReplies).toBe(false)
})

test('workspace replies acknowledge Board investigations and leave implementation private', async ({
  page,
  app,
}) => {
  await openSlackDecisions(page, app)
  const sent = commands(page, app)
  await button(page, 'Automatic replies').click()
  await button(page, 'Enable workspace replies').click()
  await expect(button(page, 'Turn off workspace replies')).toBeVisible()
  await button(page, 'Close').click()
  const channel = { sender: 'bot', channelId: 'CTEAM' } as const
  await emitMention(app, {
    ...channel,
    text: 'Please investigate the missing weekly analytics job.',
  })
  const investigation = page.getByRole('button', { name: /Open Slack mention Atlas.*investigate/ })
  await expect(investigation).toContainText('Auto-replied · On Board')
  await emitMention(app, { ...channel, text: 'Please implement a new weekly report.' })
  const change = page.getByRole('button', { name: /Open Slack mention Atlas.*implement/ })
  await expect(change).toContainText('Needs review · On Board')
  await change.click()
  await expect(dialog(page).getByRole('status')).toContainText('Implementation request')
  await button(page, 'Automatic replies').click()
  await button(page, 'Enable ping and help').click()
  const off = button(page, 'Turn off automatic replies for Atlas in #cashmine-team-ai')
  await expect(off).toBeVisible()
  await button(page, 'Turn off workspace replies').click()
  await expect(button(page, 'Enable workspace replies')).toBeVisible()
  await expect(off).toBeVisible()
  await button(page, 'Close').click()
  await emitMention(app, { ...channel, text: 'ping' })
  await expect(button(page, 'Open Slack mention Atlas in #cashmine-team-ai · ping')).toContainText(
    'Auto-replied',
  )
  await emitMention(app, { text: 'ping' })
  await expect(button(page, 'Open Slack mention Maya in #release · ping')).toContainText(
    'Needs review',
  )
  await investigation.click()
  await expect(dialog(page).getByRole('status')).toContainText('Investigation')
  const before = await state(page, app)
  const id = 'brief-' + before.slackRequests!.find((item) => item.intent === 'investigate')!.id
  const mark = before.unread?.find((item) => item.kind === 'discussion' && item.id === id)
  expect(mark).toBeDefined()
  await button(page, 'Open on Board').click()
  await button(page, 'View summary').click()
  const after = await state(page, app)
  expect(after.slackWorkspaceReplies).toBe(false)
  const delivered = after.slackRequests!.filter((item) => item.status === 'sent')
  expect(delivered).toHaveLength(2)
  expect(delivered.find((item) => item.intent === 'investigate')).toMatchObject({
    automatic: true,
    delegated: true,
  })
  expect(delivered.find((item) => item.check === 'ping')?.reply).toBe(slackChecks.ping)
  await expect
    .poll(() => sent)
    .toEqual([
      { type: 'slack.workspace', enabled: true, expected: expect.any(String) },
      {
        type: 'slack.allow',
        id: after.slackRequests?.find((item) => item.intent === 'implement')?.id,
      },
      { type: 'slack.workspace', enabled: false, expected: expect.any(String) },
      { type: 'result.seen', kind: 'discussion', id, revision: mark!.revision },
    ])
})
