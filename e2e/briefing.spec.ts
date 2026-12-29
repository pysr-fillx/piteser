import { test as base, expect, type Page } from '@playwright/test'
import type { Command, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser' })

async function state(page: Page, app: Fixture): Promise<Workspace> {
  const response = await page.request.get(app.origin + '/api/state')
  expect(response.ok()).toBe(true)
  return response.json()
}

async function command(page: Page, app: Fixture, command: Command) {
  const response = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: { requestId: crypto.randomUUID(), command },
  })
  expect(response.ok()).toBe(true)
}

test.beforeEach(async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 })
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

test('one request becomes a report and moves to Handled only after owner sign-off', async ({
  page,
  app,
}) => {
  await field(page).fill('Ask Planner to draft a plan')
  await button(page, 'Send message').click()
  await expect(button(page, 'Delegate once')).toBeVisible()
  await button(page, 'Inbox').click()
  await expect(page.getByRole('article')).toContainText('Delegate to Planner?')
  await expect(button(page, 'Delegate once')).toHaveCount(0)
  await button(page, 'Review request').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Planner’s role')
  await expect(dialog).toContainText('via cod · gpt-6.3-astra')
  const before = await state(page, app)
  expect(before.tasks).toHaveLength(0)
  expect(before.approvals[0]?.status).toBe('pending')
  const accepted = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Delegate once').click()
  expect((await accepted).postDataJSON().command).toEqual({
    type: 'approval.decide',
    id: before.approvals[0]?.id,
    approve: true,
    confirmDelegation: true,
  })
  await expect(dialog).toContainText('Report ready')
  await button(page, 'Close').click()
  await expect(button(page, 'Handled')).toContainText('0')
  await expect(button(page, 'Following up')).toContainText('0')
  await expect(page.getByRole('article')).toHaveCount(1)
  await button(page, 'Review report').click()
  await expect(dialog.getByText('Planner reports on Draft a plan')).toBeVisible()
  await button(page, 'Mark done').click()
  await expect(button(page, 'Reopen Draft a plan')).toBeVisible()
  await button(page, 'Close').click()
  await expect(page.getByRole('article')).toHaveCount(0)
  await expect(button(page, 'Handled')).toContainText('1')
  await button(page, 'Handled').click()
  await dialog.getByRole('button', { name: /Draft a plan/ }).click()
  await expect(dialog.getByText('Planner reports on Draft a plan')).toBeVisible()
  expect((await state(page, app)).tasks).toMatchObject([{ title: 'Draft a plan', done: true }])
})

test('a draft survives a fold, review, retry and an external task removal', async ({
  page,
  app,
}) => {
  await field(page).fill('Keep this private draft')
  await command(page, app, { type: 'task.create', title: 'Read the notes' })
  await command(page, app, { type: 'task.delegate', title: 'Fail once', botId: 'planner' })
  await button(page, 'Inbox').click()
  await expect(button(page, 'Following up')).toContainText('1')
  await button(page, 'Following up').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /Read the notes/ }).click()
  await page.setViewportSize({ width: 669, height: 951 })
  await expect(button(page, 'Complete Read the notes')).toBeVisible()
  await button(page, 'Back to Following up').click()
  await expect(dialog.getByRole('button', { name: /Read the notes/ })).toBeInViewport()
  await button(page, 'Close').click()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(field(page)).toBeInViewport()
  await expect(field(page)).toHaveValue('Keep this private draft')
  await expect(button(page, 'Review task')).toHaveCount(1)
  await expect(page.getByRole('region', { name: 'Inbox' })).toContainText('Fail once')
  await button(page, 'Review task').click()
  await expect(dialog).toContainText('The specialist could not reply.')
  await page.setViewportSize({ width: 669, height: 951 })
  await button(page, 'Retry').click()
  await expect(dialog.getByText('Planner reports on Fail once')).toBeVisible()
  const task = (await state(page, app)).tasks.find((item) => item.title === 'Fail once')!
  await command(page, app, { type: 'task.delete', id: task.id })
  await expect(dialog).toContainText('This item is no longer available.')
  await expect(button(page, 'Mark done')).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'Close inbox').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await expect(field(page)).toHaveValue('Keep this private draft')
  await expect(field(page)).toBeInViewport()
})

test('Discuss stages a private question and does not approve or send it', async ({ page, app }) => {
  await field(page).fill('Private plan')
  for (const query of ['First batch', 'Launch checklist', 'Release blockers']) {
    await command(page, app, { type: 'lookup.request', service: 'github', query })
  }
  await expect(button(page, 'Inbox')).toContainText('3')
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('article')).toContainText('Release blockers')
  const next = page.getByRole('button', { name: /Launch checklist/ })
  await expect(next).toBeInViewport()
  await next.click()
  await expect(page.getByRole('dialog')).toContainText('Launch checklist')
  await button(page, 'Close').click()
  await expect(button(page, 'Inbox')).toContainText('3')
  await button(page, 'Inbox').click()
  await expect(page.getByRole('article')).toHaveCount(3)
  const request = page.getByRole('article').filter({ hasText: 'First batch' })
  const discuss = request.getByRole('button', { name: 'Discuss' })
  await discuss.click()
  await button(page, 'Cancel').click()
  await button(page, 'Close inbox').click()
  await expect(field(page)).toHaveValue('Private plan')
  await button(page, 'Inbox').click()
  await discuss.click()
  await button(page, 'Add to draft').click()
  await expect(field(page)).toHaveValue(/^Private plan\n\n[\s\S]*First batch/)
  await expect(button(page, 'Send message')).toBeEnabled()
  const after = await state(page, app)
  expect(after.threads).toEqual([])
  expect(after.approvals.map((record) => record.status)).toEqual(['pending', 'pending', 'pending'])
})

test('Home lets the owner check an open task and continue a brief without losing a draft', async ({
  page,
  app,
}) => {
  await field(page).fill('Keep this note private')
  await field(page).blur()
  await command(page, app, { type: 'task.create', title: 'Find release owner' })
  const home = page.getByRole('region', { name: 'Private briefing' })
  const task = home.getByRole('button', { name: /Find release owner/ })
  await expect(task).toBeInViewport()
  await expect(home.getByRole('article')).toHaveCount(0)
  await task.click()
  await expect(button(page, 'Complete Find release owner')).toBeVisible()
  await button(page, 'Close').click()
  await command(page, app, {
    type: 'workflow.create',
    definition: {
      title: 'Release status',
      brief: 'Check the release notes.',
      finish: 'List any blockers.',
      inputs: ['Which release?'],
      specialistIds: ['planner'],
    },
  })
  const job = (await state(page, app)).workflows!.find((item) => item.title === 'Release status')!
  await command(page, app, {
    type: 'workflow.prepare',
    id: job.id,
    expected: job.version,
    answers: [''],
  })
  const question = home.getByRole('button', { name: /Release status.*Which release/ })
  await expect(question).toBeInViewport()
  await expect(task).toBeInViewport()
  await expect(field(page)).toBeInViewport()
  await question.click()
  await page.getByLabel('Which release?').fill('1.2')
  await button(page, 'Review brief and team').click()
  await expect(page.getByRole('dialog')).toContainText('1.2')
  await button(page, 'Close').click()
  await expect(field(page)).toHaveValue('Keep this note private')
  const after = await state(page, app)
  expect(after.discussions).toHaveLength(0)
  expect(after.tasks).toMatchObject([{ done: false }])
  expect(after.questions).toMatchObject([{ answers: ['1.2'] }])
})

test('snoozing a decision updates the badge and restoring it preserves the original approval', async ({
  page,
  app,
}) => {
  await command(page, app, { type: 'lookup.request', service: 'github', query: 'is:open review' })
  const original = (await state(page, app)).approvals[0]!
  await button(page, 'Inbox').click()
  await button(page, 'Snooze').click()
  await page.getByRole('menuitem', { name: 'In one hour' }).click()
  await expect(button(page, 'Snoozed')).toContainText('1')
  await expect(button(page, 'Review request')).toHaveCount(0)
  await button(page, 'Close inbox').click()
  await expect(button(page, 'Inbox')).not.toContainText('1')
  await button(page, 'Inbox').click()
  await button(page, 'Snoozed').click()
  await button(page, 'Restore').click()
  await expect(button(page, 'Restore')).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'Review request').click()
  await expect(page.getByRole('dialog')).toContainText('is:open review')
  expect((await state(page, app)).approvals).toEqual([original])
  await button(page, 'Search GitHub').click()
  await expect(page.getByRole('dialog')).toContainText('Approved via paired app')
  await expect(page.getByRole('dialog')).toContainText(original.id.slice(0, 8))
})
