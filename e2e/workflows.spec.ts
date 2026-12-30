import { test as base, expect, type Page } from '@playwright/test'
import type { Workspace } from '@piteser/core'
import { serveWith, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serveWith({ specialists: true }) })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function pair(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
}
async function state(page: Page, app: Fixture): Promise<Workspace> {
  const response = await page.request.get(app.origin + '/api/state')
  expect(response.ok()).toBe(true)
  return response.json()
}

test('save a brief on a phone, answer on a second device and review the team before running', async ({
  page,
  browser,
  app,
}) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await pair(page, app)
  await sidebar(page, 'Workflows')
  await button(page, 'Customize example').click()
  await page.getByLabel('Workflow name').fill('Trace the issue')
  await button(page, 'Save workflow').click()
  await page
    .getByRole('article')
    .filter({ hasText: 'Trace the issue' })
    .getByRole('button', { name: 'Use workflow' })
    .click()
  await page.getByLabel('What happened?').fill('The digest was late')
  await button(page, 'Save for later in Inbox').click()
  await expect(button(page, 'Continue brief')).toBeVisible()
  expect((await state(page, app)).discussions).toHaveLength(0)
  const other = await browser.newPage({ viewport: { width: 1000, height: 750 } })
  try {
    await pair(other, app)
    await button(other, 'Inbox').click()
    await other.getByRole('button', { name: /Trace the issue.*What did you expect/ }).click()
    await expect(other.getByLabel('What happened?')).toHaveValue('The digest was late')
    await other.getByLabel('What did you expect?').fill('Monday morning')
    await button(other, 'Review brief and team').click()
    const review = other.getByRole('dialog')
    await expect(review).toContainText('Monday morning')
    await expect(review).toContainText('1 · Planner')
    await expect(review).toContainText('2 · Reviewer')
    expect((await state(page, app)).discussions).toHaveLength(0)
    await button(other, 'Start private delegation').click()
    await expect(button(other, 'View summary')).toBeVisible()
    await button(other, 'Save as workflow').click()
    await expect(other.getByRole('textbox', { name: 'Brief', exact: true })).toHaveValue(
      'Trace the reported behavior. Ask the reviewer to challenge the first finding.',
    )
    await expect(other.getByRole('textbox', { name: /Inputs to collect/ })).toHaveValue(
      'What happened?\nWhat did you expect?',
    )
    await other.getByLabel('Workflow name').fill('Reusable follow-up')
    await button(other, 'Save workflow').click()
    await expect(button(page, 'Continue brief')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Reusable follow-up' })).toBeVisible()
    expect((await state(page, app)).questions).toHaveLength(0)
  } finally {
    await other.close()
  }
})

test('weekly Slack workflow stages only approved inputs and attaches a synthetic receipt', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 840 })
  await pair(page, app)
  await sidebar(page, 'Workflows')
  await button(page, 'Use workflow').click()
  const panel = page.getByRole('dialog')
  await panel.getByRole('combobox', { name: 'Report', exact: true }).selectOption('Weekly digest')
  await panel
    .getByRole('combobox', { name: 'Slack channel', exact: true })
    .selectOption('#digest-reports')
  await panel.getByLabel('Delivery date').fill('2027-01-15')
  await button(page, 'Review brief and team').click()
  await expect(panel).toContainText('Allow one Slack delivery check')
  await expect(panel).toContainText('Cashmine-ai/cashmine')
  await expect(panel.getByText('Review private patch')).toHaveCount(0)
  expect((await state(page, app)).discussions).toHaveLength(0)
  await button(page, 'Check Slack and start review').click()
  await expect(
    page.getByRole('link', { name: /Verified Slack post in #digest-reports/ }),
  ).toHaveAttribute('href', 'https://example.slack.com/archives/C123/p1800000000123456')
  const post = (await state(page, app)).discussions[0]!
  await sidebar(page, 'Projects')
  await button(page, 'Open CashMine').click()
  const receipt = page.getByRole('region', { name: 'Last verified Slack delivery' })
  await expect(receipt).toContainText('Posted 2027-01-15')
  await receipt.getByRole('button').click()
  await expect(page.locator('[data-result="' + post.lastDelivery!.entryId + '"]')).toBeFocused()
  await expect(
    page.getByRole('link', { name: /Verified Slack post in #digest-reports/ }),
  ).toBeInViewport()
  expect((await state(page, app)).discussions).toEqual([post])
})

test('the coordinator can request one private clarification and the owner can withdraw it', async ({
  page,
  app,
}) => {
  await pair(page, app)
  await page.getByRole('textbox', { name: 'Message Piteser' }).fill('Clarify the release review')
  await button(page, 'Send message').click()
  await page.getByRole('button', { name: /Release review.*Which release/ }).click()
  await page.getByLabel('Which release should I check?').fill('Release 12')
  await button(page, 'Review brief and team').click()
  await expect(page.getByRole('dialog')).toContainText('Release 12')
  await button(page, 'Withdraw brief').click()
  await button(page, 'Withdraw brief').click()
  await expect(page.getByText('This brief is closed.')).toBeVisible()
  expect((await state(page, app)).discussions).toHaveLength(0)
})

test('a schedule persists its zone, supports changes, and prepares a private brief without running it', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await pair(page, app)
  await sidebar(page, 'Schedules')
  await button(page, 'New schedule').click()
  await expect(page.getByText('Inbox review required')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Run privately on each trigger' })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('weekly')
  await page.getByLabel('Time zone').fill('Asia/Bangkok')
  await button(page, 'Enable schedule').click()
  await expect(page.getByText('Every Monday · 09:00 · Asia/Bangkok')).toBeVisible()
  await button(page, 'Pause').click()
  await expect(button(page, 'Resume')).toBeVisible()
  await page.reload()
  await button(page, 'Edit').click()
  await page.getByRole('combobox', { name: 'Trigger', exact: true }).selectOption('event')
  await page.getByRole('combobox', { name: 'Event', exact: true }).selectOption('task.failed')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('article')).toContainText('A task fails')
  await button(page, 'Resume').click()
  await button(page, 'Prepare now').click()
  await expect(page.locator('summary')).toContainText('Brief prepared')
  const saved = await state(page, app)
  expect(saved.questions).toHaveLength(1)
  expect(saved.discussions).toHaveLength(0)
  await button(page, 'Delete').click()
  await button(page, 'Delete schedule').click()
  await expect(page.getByText('Choose when to prepare a brief')).toBeVisible()
  expect((await state(page, app)).questions).toHaveLength(1)
})

test('authorize a private event schedule on a phone and switch back to Inbox drafts', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await pair(page, app)
  await sidebar(page, 'Workflows')
  await button(page, 'New workflow').click()
  const panel = page.getByRole('dialog')
  const title = 'Check digest changes'
  await panel.getByLabel('Workflow name').fill(title)
  await panel.getByRole('combobox', { name: 'Project', exact: true }).selectOption('cashmine')
  await panel.getByRole('textbox', { name: 'Brief', exact: true }).fill('Review the digest job.')
  await panel.getByLabel('Done when').fill('Explain any delivery changes.')
  await panel.getByRole('button', { name: /CashMine Engineer/ }).click()
  await button(page, 'Save workflow').click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  const job = (await state(page, app)).workflows!.find((item) => item.title === title)!
  await sidebar(page, 'Schedules')
  await button(page, 'New schedule').click()
  await panel.getByRole('combobox', { name: 'Workflow', exact: true }).selectOption(job.id)
  await panel.getByRole('combobox', { name: 'Trigger', exact: true }).selectOption('event')
  const automatic = panel.getByRole('checkbox', { name: 'Run privately on each trigger' })
  await expect(automatic).toBeChecked()
  await expect(panel).toContainText('1 · CashMine Engineer')
  await expect(panel).toContainText('Coordinator · Piteser')
  await expect(panel).toContainText('Codex · gpt-6.3-astra')
  await expect(panel).toContainText('Cashmine-ai/cashmine')
  await expect(panel).toContainText('Posting and live lookups are disabled.')
  expect(
    await panel.locator('form').evaluate((form) => form.scrollWidth - form.clientWidth),
  ).toBeLessThanOrEqual(1)
  const creating = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Authorize private runs').click()
  expect((await creating).postDataJSON().command).toMatchObject({
    type: 'schedule.create',
    workflowId: job.id,
    privateRun: {
      coordinator: { id: 'piteser' },
      specialists: [{ id: 'cashmine-engineer', provider: 'cod', model: 'gpt-6.3-astra' }],
      repositories: [['Cashmine-ai/cashmine']],
    },
  })
  const row = page.getByRole('article').filter({ hasText: title })
  await expect(row).toContainText('Automatic private runs')
  const saved = await state(page, app)
  expect(saved.schedules![0]?.privateRunKey).toBeTruthy()
  expect(saved.discussions).toHaveLength(0)
  // A matching task report starts the private team through the local fixture.
  const report = await page.request.post(app.origin + '/api/commands', {
    headers: { origin: app.origin },
    data: {
      requestId: 'digest-report',
      command: {
        type: 'task.delegate',
        project: 'cashmine',
        botId: 'reviewer',
        title: 'Review the digest',
      },
    },
  })
  expect(report.ok()).toBe(true)
  await expect(row.locator('summary')).toContainText('Private run started')
  await expect
    .poll(
      async () =>
        (await state(page, app)).discussions.find((post) => post.workflowId === job.id)?.assignment
          ?.status,
    )
    .toBe('completed')
  expect((await state(page, app)).questions).toHaveLength(0)
  await button(page, 'Prepare now').click()
  await expect(row.locator('summary')).toContainText('Brief prepared')
  const manual = await state(page, app)
  expect(manual.questions).toHaveLength(1)
  expect(manual.discussions).toHaveLength(1)

  await page.reload()
  await button(page, 'Edit').click()
  await expect(automatic).toBeChecked()
  await automatic.uncheck()
  const editing = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Save changes').click()
  expect((await editing).postDataJSON().command).not.toHaveProperty('privateRun')
  await expect(row).toContainText('Inbox drafts')
  expect((await state(page, app)).schedules![0]?.privateRunKey).toBeUndefined()
  await button(page, 'Edit').click()
  await expect(automatic).not.toBeChecked()
})
