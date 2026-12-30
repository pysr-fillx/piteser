import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page, bot: string) =>
  page.getByRole('textbox', { name: 'Message ' + bot, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')

async function pair(page: Page, app: Fixture, width = 402, height = 874) {
  await page.setViewportSize({ width, height })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await button(page, 'Open sidebar').click()
  await expect(button(page, 'Chat with Planner')).toBeInViewport()
}

test('specialist drafts, explicit routes and conversation identities survive a fold and an update', async ({
  page,
  app,
}) => {
  await pair(page, app, 466, 678)
  await button(page, 'Chat with Planner').click()
  await expect(button(page, 'Choose a bot')).toContainText('Planner')
  await input(page, 'Planner').fill('Check the timeline')
  await button(page, 'Choose a model').click()
  await button(page, 'deepseek-v4-flash').click()
  await button(page, 'Choose a bot').click()
  await dialog(page).getByRole('button', { name: 'Chat with Reviewer' }).click()
  await expect(input(page, 'Reviewer')).toHaveValue('')
  await expect(button(page, 'Choose a model')).toContainText('Codex · gpt-6.3-astra')
  await input(page, 'Reviewer').fill('Find risks')
  await button(page, 'Open sidebar').click()
  await expect(button(page, 'Resume draft with Reviewer')).toContainText('Find risks')
  await button(page, 'Resume draft with Planner').click()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(input(page, 'Planner')).toHaveValue('Check the timeline')
  await page.evaluate(() => window.dispatchEvent(new Event('piteser:reload')))
  await page.reload()
  await expect(input(page, 'Planner')).toHaveValue('Check the timeline')
  await expect(button(page, 'Choose a model')).toContainText('Codeo · deepseek-v4-flash')
  const sent = page.waitForRequest(app.origin + '/api/agent')
  await button(page, 'Send message').click()
  expect((await sent).postDataJSON().forwardedProps).toEqual({
    botId: 'planner',
    provider: 'codeo',
    model: 'deepseek-v4-flash',
  })
  await expect(page.getByRole('article')).toContainText('Planner received your message.')
  await expect(button(page, 'Open chat Check the timeline')).toContainText('Planner')
  await button(page, 'Chat with Planner').click()
  await expect(input(page, 'Planner')).toHaveValue('')
  await expect(button(page, 'Choose a model')).toContainText('Codex · gpt-6.3-astra')
  await button(page, 'Chat with Reviewer').click()
  await expect(input(page, 'Reviewer')).toHaveValue('Find risks')
  await button(page, 'New chat').click()
  await expect(input(page, 'Piteser')).toHaveValue('')
  await button(page, 'Open chat Check the timeline').click()
  await expect(button(page, 'Choose a model')).toContainText('Codeo · deepseek-v4-flash')
  await expect(button(page, 'Choose a bot')).toHaveCount(0)
  await expect(input(page, 'Planner')).toBeVisible()
})

test('bot editor validates names, binds the selected route and retains removed rooms as read-only', async ({
  page,
  app,
}) => {
  await pair(page, app, 320, 568)
  await button(page, 'Tools').click()
  await button(page, 'Agent directory').click()
  await button(page, 'Edit Piteser').click()
  await expect(page.getByLabel('Name', { exact: true })).toBeDisabled()
  await expect(button(page, 'Remove bot')).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'New bot').click()
  const name = page.getByLabel('Name', { exact: true })
  await name.fill('pLaNnEr')
  await expect(dialog(page)).toContainText('This name is taken.')
  await name.fill('Two names')
  await expect(dialog(page)).toContainText('Use one word')
  await name.fill('Writer')
  await page.getByLabel('Role', { exact: true }).fill('Suggest clear edits to a draft.')
  await button(page, 'Choose bot model').click()
  await button(page, 'deepseek-v4-flash').click()
  await expect(name).toHaveValue('Writer')
  await button(page, 'Create bot').click()
  await button(page, 'Start chat with Writer').click()
  await expect(button(page, 'Choose a model')).toContainText('Codeo · deepseek-v4-flash')
  await input(page, 'Writer').fill('First draft')
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Writer received your message.')
  await button(page, 'Open sidebar').click()
  await button(page, 'Manage bots').click()
  await button(page, 'Edit Writer').click()
  await name.fill('Editor')
  await button(page, 'Save changes').click()
  await expect(button(page, 'Access for Editor')).toContainText('Suggest clear edits')
  await button(page, 'Close').click()
  await expect(button(page, 'Open chat First draft')).toContainText('Editor')
  await button(page, 'Open chat First draft').click()
  await expect(input(page, 'Editor')).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Writer received your message.')
  await button(page, 'Open sidebar').click()
  await button(page, 'Manage bots').click()
  await button(page, 'Edit Editor').click()
  await button(page, 'Remove bot').click()
  await expect(dialog(page)).toContainText('read-only')
  await button(page, 'Remove').click()
  // The confirmation also hides the bot list and has its own Close button.
  // Wait for the refreshed list before checking removal or closing the panel.
  const bots = page.getByRole('dialog', { name: 'Agents', exact: true })
  await expect(bots).toBeVisible()
  await expect(button(page, 'Edit Editor')).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'Open chat First draft').click()
  await expect(page.getByText('This bot was removed.', { exact: false })).toBeVisible()
  await expect(button(page, 'Send message')).toHaveCount(0)
  await button(page, 'Chat with another bot').click()
  await dialog(page).getByRole('button', { name: 'Chat with Piteser' }).click()
  await expect(input(page, 'Piteser')).toHaveValue('')
})

test('a missing specialist route requires an explicit choice and never changes the recipient', async ({
  page,
  app,
}) => {
  await pair(page, app)
  await button(page, 'Manage bots').click()
  await button(page, 'Edit Planner').click()
  await button(page, 'Choose bot model').click()
  await button(page, 'gpt-6.3-astra via codeo').click()
  await button(page, 'Save changes').click()
  await button(page, 'Start chat with Planner').click()
  await expect(button(page, 'Choose a model')).toContainText('Codeo')
  await app.restart({ codeo: false })
  await page.reload()
  await input(page, 'Planner').fill('Review my schedule')
  await expect(
    page.getByText('codeo · gpt-6.3-astra is unavailable.', { exact: false }),
  ).toBeVisible()
  await expect(button(page, 'Send message')).toBeDisabled()
  await button(page, 'Choose a model').click()
  await button(page, 'gpt-6.3-astra').click()
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Planner received your message.')
  await button(page, 'Open sidebar').click()
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  await page.getByLabel('Assign new task').selectOption('planner')
  await page.getByPlaceholder('Add a task').fill('Review the dates')
  await expect(button(page, 'Add and run')).toBeDisabled()
  await expect(dialog(page)).toContainText('Unavailable')
})

test('tasks assign, run, report and retain old runs until the owner marks them done', async ({
  page,
  app,
}) => {
  await pair(page, app, 320, 568)
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  const title = 'Plan the pilot'
  await page.getByPlaceholder('Add a task').fill(title)
  await button(page, 'Add').click()
  const owner = page.getByRole('combobox', { name: 'Assign ' + title })
  await expect(owner).toHaveValue('piteser')
  await expect(button(page, 'Run')).toBeHidden()
  await owner.selectOption('planner')
  const running = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Run').click()
  expect((await running).postDataJSON().command).toMatchObject({
    type: 'task.run',
    expectedBot: {
      id: 'planner',
      name: 'Planner',
      role: expect.any(String),
      provider: 'cod',
      model: 'gpt-6.3-astra',
      coordinator: false,
    },
  })
  await expect(dialog(page)).toContainText('Report ready')
  await page.getByText('Review report', { exact: true }).click()
  await expect(dialog(page)).toContainText('Planner reports on Plan the pilot')
  await expect(button(page, 'Complete ' + title)).toBeEnabled()
  await owner.selectOption('reviewer')
  await button(page, 'Run').click()
  await expect(page.getByText('Review report', { exact: true })).toBeVisible()
  await page.getByText('Review report', { exact: true }).click()
  await expect(page.getByText('Reviewer reports on Plan the pilot')).toBeVisible()
  await page.getByText('Previous runs (1)').click()
  await page.getByText('Planner · Report ready').click()
  await expect(page.getByText('Planner reports on Plan the pilot')).toBeVisible()
  await button(page, 'Mark done').click()
  await expect(owner).toBeDisabled()
  await expect(button(page, 'Reopen ' + title)).toBeEnabled()
  await page.reload()
  await button(page, 'Tasks').click()
  await expect(owner).toHaveValue('reviewer')
  await expect(button(page, 'Reopen ' + title)).toBeVisible()
  await expect
    .poll(() => dialog(page).evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0)
})

test('direct delegation can stop safely, protects open assignments and retries a failed report', async ({
  page,
  app,
}) => {
  await pair(page, app)
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  const add = page.getByPlaceholder('Add a task')
  await page.getByLabel('Assign new task').selectOption('planner')
  await add.fill('Wait for a specialist')
  const delegated = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Add and run').click()
  expect((await delegated).postDataJSON().command).toMatchObject({
    type: 'task.delegate',
    botId: 'planner',
    expectedBot: {
      id: 'planner',
      name: 'Planner',
      role: expect.any(String),
      provider: 'cod',
      model: 'gpt-6.3-astra',
      coordinator: false,
    },
  })
  const task = page.getByRole('region', { name: 'Wait for a specialist' })
  await expect(task).toContainText('Working')
  await expect(task.getByRole('combobox')).toBeDisabled()
  await expect(button(page, 'Complete Wait for a specialist')).toBeDisabled()
  await button(page, 'Stop').click()
  await expect(task).toContainText('Stopped')
  await expect(task.getByRole('combobox')).toBeEnabled()
  await add.fill('Fail once')
  await button(page, 'Add and run').click()
  await expect(dialog(page)).toContainText('The specialist could not reply.')
  await button(page, 'Retry').click()
  await page.getByText('Review report', { exact: true }).click()
  await expect(page.getByText('Planner reports on Fail once')).toBeVisible()
  await button(page, 'Close').click()
  await button(page, 'Agent directory').click()
  await button(page, 'Edit Planner').click()
  await expect(button(page, 'Remove bot')).toBeDisabled()
  await expect(dialog(page)).toContainText('Reassign or finish')
})

test('an approval shows the receiving bot and role, dispatches only after confirmation and links its report', async ({
  page,
  app,
}) => {
  await pair(page, app)
  await button(page, 'New chat').click()
  const ask = async () => {
    await input(page, 'Piteser').fill('Ask Planner to draft a plan')
    await button(page, 'Send message').click()
    await expect(button(page, 'Delegate once')).toBeVisible()
  }
  await ask()
  await expect(page.getByText('Planner’s role')).toBeVisible()
  await expect(page.getByText('Turn an objective', { exact: false })).toBeVisible()
  await expect(page.getByText('via cod · gpt-6.3-astra', { exact: false })).toBeVisible()
  const tasks = async () => (await (await page.request.get(app.origin + '/api/state')).json()).tasks
  expect(await tasks()).toEqual([])
  // A different device can change the role while this review is open.
  const updated = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: {
      requestId: crypto.randomUUID(),
      command: {
        type: 'bot.update',
        id: 'planner',
        name: 'Planner',
        role: 'Write a two-day schedule.',
        provider: 'cod',
        model: 'gpt-6.3-astra',
      },
    },
  })
  expect(updated.ok()).toBe(true)
  await expect(button(page, 'Delegate once')).toBeDisabled()
  await expect(page.getByText('This bot changed or was removed.', { exact: false })).toBeVisible()
  await button(page, 'Deny').click()
  await expect(page.getByText('denied', { exact: true })).toBeVisible()
  expect(await tasks()).toEqual([])
  await ask()
  // Replay WebKit delivering the previous auto-scroll after the report
  // grows the card, before the resize observer sees its new height.
  await page.getByRole('region', { name: 'Conversation' }).evaluate((pane) => {
    const report = new MutationObserver(() => {
      if (!pane.querySelector('section[aria-label="Draft a plan"] summary')) return
      report.disconnect()
      pane.dispatchEvent(new Event('scroll'))
    })
    report.observe(pane, { childList: true, subtree: true })
  })
  const accepted = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Delegate once').click()
  expect((await accepted).postDataJSON().command).toMatchObject({
    type: 'approval.decide',
    approve: true,
    confirmDelegation: true,
  })
  // Chat scrolls to the newly completed task. Wait for the whole disclosure
  // to enter the pane before clicking, so WebKit does not scroll it mid-press.
  const task = page.getByRole('region', { name: 'Draft a plan', exact: true })
  const disclosure = task
    .locator('details')
    .filter({ has: page.getByText('Review report', { exact: true }) })
  const summary = disclosure.locator('summary')
  await expect(summary).toBeInViewport({ ratio: 1 })
  await summary.click()
  await expect(disclosure).toHaveJSProperty('open', true)
  await expect(page.getByText('Planner reports on Draft a plan')).toBeVisible()
  await button(page, 'Mark done').click()
  await expect.poll(tasks).toMatchObject([{ botId: 'planner', done: true }])
})

test('a server rollback pauses sending and keeps the specialist draft until a successful retry', async ({
  page,
  app,
}) => {
  // WebKit routes API traffic through the installed service worker, bypassing
  // Playwright's network interception. Change only the returned JSON shape.
  await page.addInitScript(() => {
    const request = window.fetch
    window.fetch = async (path, init) => {
      const rolledBack = path === '/api/state' && sessionStorage.getItem('simulate-rollback')
      const response = await request(path, init)
      if (!rolledBack) return response
      const old = await response.json()
      delete old.bots
      return Response.json(old)
    }
  })
  await pair(page, app)
  await button(page, 'Chat with Reviewer').click()
  const draft = 'Review this tomorrow'
  await input(page, 'Reviewer').fill(draft)
  const sends: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/agent')
      sends.push(request.postDataJSON().forwardedProps.botId)
  })
  const rollback = () => page.evaluate(() => sessionStorage.setItem('simulate-rollback', 'true'))
  const recover = async () => {
    await expect(dialog(page)).toContainText('Sending is paused.')
    await expect(button(page, 'Check for updates')).toBeVisible()
    // The initial revision event can refetch state after a reload. Keep the
    // simulated rollback in place until the real click starts the retry.
    const retry = button(page, 'Retry connection')
    await retry.evaluate((element) =>
      element.addEventListener('click', () => sessionStorage.removeItem('simulate-rollback'), {
        capture: true,
        once: true,
      }),
    )
    await retry.click()
    await expect(dialog(page)).toHaveCount(0)
  }
  await rollback()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(dialog(page)).toContainText('Sending is paused.')
  await expect(page.locator('button[aria-label="Send message"]')).toBeDisabled()
  await recover()
  await expect(input(page, 'Reviewer')).toHaveValue(draft)
  expect(sends).toEqual([])
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Reviewer received your message.')
  expect(sends).toEqual(['reviewer'])
  await rollback()
  await page.reload()
  await recover()
  await expect(input(page, 'Reviewer')).toBeVisible()
  expect(sends).toEqual(['reviewer'])
})

test('dependency blockers guide the owner to the right task and wait for an explicit start', async ({
  page,
  app,
}) => {
  await pair(page, app, 360, 760)
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  const title = page.getByPlaceholder('Add a task')
  await title.fill('Check dates')
  await button(page, 'Add').click()
  await expect(button(page, 'Complete Check dates')).toBeVisible()
  await title.fill('Make plan')
  await page.getByLabel('Assign new task').selectOption('planner')
  await page.getByText('New task dependencies', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Check dates' }).check()
  await expect(button(page, 'Add and run')).toBeDisabled()
  await button(page, 'Add').click()
  const child = page.getByRole('region', { name: 'Make plan', exact: true })
  await expect(child).toContainText('Blocked')
  await expect(child.getByRole('button', { name: 'Run', exact: true })).toBeDisabled()
  await expect(button(page, 'Complete Make plan')).toBeDisabled()
  await expect(button(page, 'Remove Check dates')).toBeDisabled()
  await button(page, 'Blocked 1').click()
  await child.getByRole('button', { name: 'Check dates', exact: true }).click()
  await expect(button(page, 'Complete Make plan')).toHaveCount(0)
  await button(page, 'Complete Check dates').click()
  await expect(button(page, 'Reopen Check dates')).toBeEnabled()
  await button(page, 'All tasks').click()
  await button(page, 'Ready 1').click()
  await expect(child).toContainText('Ready')
  await expect(button(page, 'Run')).toBeEnabled()
  await expect(child).not.toContainText('Working')
  await button(page, 'Run').click()
  await expect(child).toContainText('Report ready')
  await child.getByRole('button', { name: 'Dependencies', exact: true }).click()
  await child.getByRole('checkbox', { name: 'Check dates' }).uncheck()
  await button(page, 'Save dependencies').click()
  await expect(child).toContainText('Previous runs (1)')
  await button(page, 'All 2').click()
  await expect(button(page, 'Remove Check dates')).toBeEnabled()
})
