import { expect, test as base, type Page } from '@playwright/test'
import type { Workspace } from '@piteser/core'
import { serveWith, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serveWith({ specialists: true }) })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const state = async (page: Page, app: Fixture): Promise<Workspace> =>
  (await page.request.get(app.origin + '/api/state')).json()
const field = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser', exact: true })
async function pair(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
}

async function project(page: Page, title: string) {
  await sidebar(page, 'Projects')
  await button(page, 'Open ' + title).click()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
}
async function send(page: Page, message: string) {
  await field(page).fill(message)
  await button(page, 'Send message').click()
}

test('project chats isolate unsent drafts, rosters, approvals and tasks from Home across folding and reload', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 770 })
  await pair(page, app)
  await field(page).fill('Keep this private draft')
  await button(page, 'Open a project').click()
  for (const title of ['CashMine', 'FillX', 'NEP2', 'Fanvo'])
    await expect(button(page, 'Open ' + title)).toBeVisible()
  await button(page, 'Open CashMine').click()
  await expect(button(page, 'Start CashMine chat with CashMine Engineer')).toBeVisible()
  await expect(button(page, 'Start CashMine chat with FillX Engineer')).toHaveCount(0)
  await button(page, 'Project settings').click()
  await dialog(page)
    .getByRole('textbox', { name: 'Project brief' })
    .fill('Milestone is the weekly report.')
  await dialog(page).getByRole('checkbox', { name: 'Reviewer' }).uncheck()
  await button(page, 'Save project').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Start CashMine chat with Reviewer')).toHaveCount(0)
  await button(page, 'Start project chat').click()
  await expect(field(page)).toHaveValue('')
  await expect(page.getByText('Milestone is the weekly report.')).toBeVisible()
  await field(page).fill('Ask later about CashMine')
  await sidebar(page, 'Piteser home')
  await expect(field(page)).toHaveValue('Keep this private draft')
  await button(page, 'Open sidebar').click()
  await button(page, 'Resume draft with Piteser · CashMine').click()
  await expect(field(page)).toHaveValue('Ask later about CashMine')
  await field(page).evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(4, 9))
  await page.setViewportSize({ width: 951, height: 669 })
  // A remount on unfold can discard the first edit and send the old draft.
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(field(page)).toHaveJSProperty('selectionStart', 4)
  await expect(field(page)).toHaveJSProperty('selectionEnd', 9)
  await send(page, 'Add a task: Check the CashMine brief')
  await expect(page.getByRole('article').first()).toContainText(
    'Add a task: Check the CashMine brief',
  )
  await expect(button(page, 'Create task')).toBeVisible()
  await expect.poll(async () => (await state(page, app)).approvals[0]?.project).toBe('cashmine')
  await page.reload()
  await expect(button(page, 'CashMine')).toBeVisible()
  await button(page, 'CashMine').click()
  await page
    .getByRole('region', { name: 'Needs you' })
    .getByRole('button', { name: /Check the CashMine brief/ })
    .click()
  await dialog(page).getByRole('button', { name: 'Create task', exact: true }).click()
  await expect.poll(async () => (await state(page, app)).tasks[0]?.project).toBe('cashmine')
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Filter Inbox by project' })).toHaveValue(
    'cashmine',
  )
  await button(page, 'Inbox').click()
  await button(page, 'CashMine').click()
  await page
    .getByRole('region', { name: 'Project tasks' })
    .getByRole('button', { name: /Check the CashMine brief/ })
    .click()
  await expect(dialog(page).getByRole('button', { name: 'All tasks' })).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'Start project chat').click()
  await send(page, 'What is open?')
  await expect(page.locator('main')).toContainText('Check the CashMine brief')
  await button(page, 'New chat').click()
  await send(page, 'What is open outside the project?')
  await expect(page.locator('main')).toContainText('You have a clear schedule.')
  await expect(page.locator('main')).not.toContainText('Check the CashMine brief')
})

test('updates from a second device preserve an open editor and block stale project settings', async ({
  app,
  browser,
  page,
}) => {
  await pair(page, app)
  const other = await browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    await pair(other, app)
    for (const device of [page, other]) {
      await project(device, 'Fanvo')
      await button(device, 'Project settings').click()
    }
    await dialog(other).getByRole('textbox', { name: 'Project brief' }).fill('A newer device draft')
    await dialog(page).getByRole('textbox', { name: 'Project brief' }).fill('Host decision 12')
    await button(page, 'Save project').click()
    await expect(dialog(other).getByRole('alert')).toContainText('changed on another device')
    await expect(dialog(other).getByRole('textbox', { name: 'Project brief' })).toHaveValue(
      'A newer device draft',
    )
    await expect(button(other, 'Save project')).toBeDisabled()
    await button(other, 'Cancel').click()
    await other.reload()
    await expect(other.getByText('Host decision 12')).toBeVisible()
    await expect(other.getByText('A newer device draft')).toHaveCount(0)
    await button(other, 'Start project chat').click()
    await field(other).fill('Hold this until review')
    await button(page, 'Project settings').click()
    await dialog(page).getByRole('textbox', { name: 'Project brief' }).fill('Host decision 13')
    await button(page, 'Save project').click()
    await expect(other.getByRole('alert')).toContainText('Host decision 13')
    await expect(button(other, 'Send message')).toBeDisabled()
    await field(other).fill('A revised draft')
    await expect(button(other, 'Send message')).toBeDisabled()
    await button(other, 'Use current settings').click()
    await expect(field(other)).toHaveValue('A revised draft')
    await button(other, 'Send message').click()
    await expect(other.getByRole('article')).toContainText('A revised draft')
    await expect(button(other, 'Copy reply')).toBeVisible()
  } finally {
    await other.close()
  }
})

test('project Board and Inbox filters follow the same records, with no extra task executions', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 360, height: 736 })
  await pair(page, app)
  await project(page, 'NEP2')
  await button(page, 'Add task').click()
  await dialog(page).getByRole('textbox', { name: 'Task', exact: true }).fill('Trace the news feed')
  await dialog(page).getByRole('combobox', { name: 'Assigned to' }).selectOption('planner')
  await dialog(page).getByRole('button', { name: 'Add task' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByText('Trace the news feed')).toBeVisible()
  await button(page, 'Open Board').click()
  const filter = page.getByRole('combobox', { name: 'Filter Board by project' })
  await expect(filter).toHaveValue('nep2')
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill('NEP2 rollout')
  await page.getByLabel('Post body').fill('Readiness evidence')
  await button(page, 'Publish post').click()
  await expect(page.getByRole('heading', { name: 'NEP2 rollout' })).toBeVisible()
  await button(page, 'Back to Board').click()
  await filter.selectOption('fanvo')
  await expect(button(page, 'NEP2 rollout')).toHaveCount(0)
  await filter.selectOption('nep2')
  await expect(button(page, 'NEP2 rollout')).toBeVisible()
  await project(page, 'NEP2')
  await expect(page.getByRole('region', { name: 'Board' })).toContainText('NEP2 rollout')
  await page.getByRole('button', { name: /Review history/ }).click()
  await expect(page.getByRole('combobox', { name: 'Filter Inbox by project' })).toHaveValue('nep2')
  await button(page, 'Following up').click()
  await expect(dialog(page)).toContainText('Trace the news feed')
  const latest = await state(page, app)
  expect(latest.tasks).toHaveLength(1)
  expect(latest.tasks[0]?.work).toBeUndefined()
  expect(latest.discussions[0]?.project).toBe('nep2')
  expect(latest.discussions[0]?.running).toBe(false)
})
