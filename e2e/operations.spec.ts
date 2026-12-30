import { test as base, expect, type Page } from '@playwright/test'
import { type Fixture, serveWith } from './fixture.ts'
import { domains, domainPath } from '@piteser/core/operations'

const test = base.extend<{ app: Fixture }>({ app: serveWith({ operations: true }) })

async function paired(page: Page, app: Fixture) {
  const response = await page.request.post(app.origin + '/api/session', {
    data: { code: app.code() },
    headers: { origin: app.origin },
  })
  expect(response.ok()).toBeTruthy()
}

async function fit(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0)
}

test('pairing from a console link returns to the requested view and shares the chat session', async ({
  app,
  page,
}) => {
  const target = app.origin + '/console/agents/?id=cashmine-engineer'
  await page.goto(target)
  await expect(page.getByText(/Coinbase/)).toHaveCount(0)
  await page.getByRole('link', { name: 'Open Piteser' }).click()
  await page.getByLabel('One-time code').fill(app.code())
  await page.getByRole('button', { name: 'Connect device' }).click()
  await expect(page).toHaveURL(target)
  await expect(page.getByRole('region', { name: 'Assignments' })).toContainText('Coinbase')
  await page.getByRole('link', { name: 'Work', exact: true }).click()
  await expect(page).toHaveURL(app.origin + '/console')
  await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to chat' }).click()
  await expect(page.getByRole('link', { name: 'Operations', exact: true })).toBeVisible()
})

test('one document and one live stream cover lazy views, selections and history', async ({
  app,
  page,
}) => {
  await paired(page, app)
  const requests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      request.isNavigationRequest() ||
      path === '/api/events' ||
      path.startsWith('/console/assets/')
    )
      requests.push(path)
  })
  const entry = app.origin + '/console/agents/?id=cashmine-engineer'
  await page.goto(entry)
  const navigation = page.getByRole('navigation', { name: 'Operations' })
  const agent = page.getByRole('region', { name: 'Agent details' })
  await expect(agent.getByRole('link', { name: 'Tools for CashMine Engineer' })).toBeVisible()
  await expect(page.locator('header').first()).toContainText('Live')
  const shell = await navigation.elementHandle()
  expect(requests.some((path) => path.includes('/Tools-'))).toBe(false)

  await agent
    .getByRole('region', { name: 'Assignments' })
    .getByRole('link', { name: /CashMine Maintainer/ })
    .first()
    .click()
  await expect(page).toHaveURL(/agents\/\?id=cashmine-maintainer$/)
  await expect(agent.getByRole('link', { name: 'Tools for CashMine Maintainer' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(entry)
  await expect(agent.getByRole('link', { name: 'Tools for CashMine Engineer' })).toBeVisible()
  await page.goForward()
  await expect(agent.getByRole('link', { name: 'Tools for CashMine Maintainer' })).toBeVisible()

  await navigation.getByRole('link', { name: 'Tools', exact: true }).press('Enter')
  await expect(page).toHaveTitle('Tools · Piteser')
  await expect(page.getByRole('heading', { level: 1, name: 'Tools' })).toBeFocused()
  await page.getByRole('button', { name: 'Inspect Telegram bot', exact: true }).click()
  await expect(page).toHaveURL(/tools\/\?id=telegram$/)
  await navigation.getByRole('link', { name: 'Work', exact: true }).click()
  await page.getByRole('button', { name: 'Timeline', exact: true }).click()
  await page.goBack()
  await expect(page.getByRole('region', { name: 'Tool details' })).toContainText('Auth rejected')
  await page.goForward()
  await expect(page.getByRole('button', { name: 'Timeline', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await navigation.getByRole('link', { name: 'Work', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Kanban', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await shell.evaluate((node) => node.isConnected)).toBe(true)
  expect(requests.filter((path) => path.includes('/Tools-'))).toHaveLength(1)
  expect(requests.filter((path) => !path.startsWith('/console/assets/'))).toEqual([
    '/console/agents/',
    '/api/events',
  ])
})

test('a missing view bundle leaves navigation and deep link recovery available', async ({
  app,
  page,
}) => {
  await paired(page, app)
  await page.goto(app.origin + '/console')
  const navigation = page.getByRole('navigation', { name: 'Operations' })
  await expect(page.getByRole('button', { name: 'Timeline', exact: true })).toBeVisible()
  await page.route('**/console/assets/Intake-*.js', (route) => route.fulfill({ status: 404 }), {
    times: 1,
  })
  const intake = navigation.getByRole('link', { name: 'Intake' })
  await intake.click()
  const retry = page.getByRole('link', { name: 'Reload console' })
  await expect(retry).toHaveAttribute('href', app.origin + '/console/intake/')
  await navigation.getByRole('link', { name: 'Work', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Timeline', exact: true })).toBeVisible()
  await intake.click()
  await retry.click()
  await expect(page).toHaveURL(app.origin + '/console/intake/')
  await expect(page.getByRole('navigation', { name: 'Arrivals' })).toBeVisible()
})

test('a paired device can trace two Slack requests as one item in both work views', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await page.getByRole('button', { name: 'Connect device' }).click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.getByRole('link', { name: 'Operations', exact: true }).click()
  await expect(page).toHaveURL(app.origin + '/console')
  const shell = await page.getByRole('navigation', { name: 'Operations' }).elementHandle()
  const card = page.getByRole('button', { name: /Why didn’t the agent answer the A4/ })
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('2 pending')
  await page.getByRole('button', { name: 'Filter by Slack' }).click()
  await expect(page.getByLabel('Source', { exact: true })).toHaveValue('slack')
  await page.getByLabel('Status', { exact: true }).selectOption('review')
  await page.getByRole('searchbox', { name: 'Search work' }).fill('A4')
  await expect(page.getByRole('status')).toContainText('1 of')
  await page.getByRole('button', { name: 'Timeline', exact: true }).click()
  await expect(page).toHaveURL(/view=timeline/)
  expect(page.url()).not.toContain('A4')
  const trace = page.getByRole('link', {
    name: /Open trace for Why didn’t the agent answer the A4/,
  })
  // The strip keeps only the latest events. The follow-up's draft review
  // is committed immediately after its completed Board run.
  await expect(trace).toContainText('Review requested')
  await expect(trace.getByRole('img')).toHaveAttribute(
    'aria-label',
    /Board run completed, Review requested$/,
  )
  const linkedTrace = new URL((await trace.getAttribute('href'))!, app.origin)
  await card.click()
  const dialog = page.getByRole('dialog', { name: 'Work details' })
  await expect(dialog).toContainText('Responsible agents')
  const work = new URL(page.url()).searchParams.get('id')
  expect(work).toBeTruthy()
  expect(linkedTrace.searchParams.get('id')).toBe(work)
  const stages = dialog.getByRole('group', { name: 'Recent events by stage' })
  await expect(stages.getByRole('link')).toHaveCount(4)
  const execution = await stages
    .getByRole('link', { name: /Execution events/ })
    .getAttribute('href')
  expect(new URL(execution!, app.origin).searchParams.get('id')).toBe(work)
  await dialog.getByRole('link', { name: 'Intake', exact: true }).click()
  const source = page.getByLabel('Selected arrival')
  await expect(source).toContainText('#team-ai')
  await expect(source).toContainText('Did the specialist finish')
  await expect(source).toContainText('Why didn’t the agent answer')
  await expect(
    source.getByRole('region', { name: 'Related work' }).getByRole('link', { name: /Planner/ }),
  ).toBeVisible()
  const routing = source.getByRole('region', { name: 'Routing decision' })
  await expect(routing).toContainText('Continued work')
  const starter = routing.getByRole('link', { name: /Thread starter · #1/ })
  const replyId = new URL(page.url()).searchParams.get('id')
  expect(replyId).toBeTruthy()
  expect(replyId).not.toBe(work)
  expect(new URL((await starter.getAttribute('href'))!, app.origin).searchParams.get('id')).toBe(
    work,
  )
  await starter.click()
  await expect(routing).toContainText('New work')
  expect(new URL(page.url()).searchParams.get('id')).toBe(work)
  await source.getByRole('button', { name: /Did the specialist finish/ }).click()
  await expect(routing).toContainText('Continued work')
  expect(new URL(page.url()).searchParams.get('id')).toBe(replyId)
  await source.getByLabel('Raw source').click()
  await expect(source).toContainText('<@UBOT>')
  await expect(source).toContainText('threadTs')
  await source.getByRole('link', { name: 'Trace', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Work trace' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBe(work)
  const events = page.getByRole('region', { name: 'Event history' })
  const stage = page.getByLabel('Activity stage')
  await stage.selectOption('intake')
  await expect(events.getByText('Slack request received', { exact: true })).toHaveCount(2)
  await stage.selectOption('execution')
  await expect(events.getByText('Board run completed', { exact: true })).toHaveCount(2)
  await stage.selectOption('routing')
  await expect(page).toHaveURL(/stage=routing/)
  await expect(events.getByText('Model chose private research', { exact: true })).toHaveCount(2)
  await events.getByText('1 model call · Evidence and timing').first().click()
  await expect(events.getByRole('link', { name: /^cod \/ \S+/ })).toHaveAttribute(
    'href',
    '/console/tools/?id=cod',
  )
  expect(await shell.evaluate((node) => node.isConnected)).toBe(true)
  const retained = await page.evaluate(async () => {
    const urls = await Promise.all(
      (await caches.keys()).map(async (name) =>
        (await (await caches.open(name)).keys()).map((entry) => new URL(entry.url).pathname),
      ),
    )
    return urls.flat().filter((path) => path.startsWith('/api/') || path.startsWith('/console'))
  })
  expect(retained).toEqual([])
})

test('agent assignments, access probes and trigger history use the same paired workspace', async ({
  app,
  page,
}) => {
  await paired(page, app)
  await page.goto(app.origin + '/console/agents/?id=cashmine-engineer')
  await expect(page.getByRole('region', { name: 'Assignments' })).toContainText('Coinbase')
  await expect(
    page
      .getByRole('region', { name: 'Assignments' })
      .getByRole('link', { name: /CashMine Maintainer/ })
      .first(),
  ).toHaveAttribute('href', '/console/agents/?id=cashmine-maintainer')
  await expect(page.getByRole('region', { name: 'Model calls' })).toContainText('Run #')
  await page.getByRole('link', { name: 'Tools for CashMine Engineer' }).click()
  await expect(page.getByRole('region', { name: 'Tool inventory' })).toBeVisible()
  await page.goto(app.origin + '/console/tools/?id=telegram')
  const details = page.getByRole('region', { name: 'Tool details' })
  await expect(details).toContainText('Auth rejected')
  await page.getByRole('button', { name: 'Inspect Slack', exact: true }).click()
  await expect(details).toContainText('Verified')
  await page.getByRole('button', { name: 'Inspect Notion', exact: true }).click()
  await expect(details).toContainText('Unchecked')
  const check = details.getByRole('button', { name: 'Check now' })
  await expect(check).toBeEnabled()
  const checked = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/operations/tools') &&
      response.request().postDataJSON().check === 'notion',
  )
  await check.click()
  expect((await checked).status()).toBe(200)
  await expect(details).toContainText('Verified')
  await expect(details.getByRole('button', { name: /Check in/ })).toBeDisabled()
  await page.getByRole('link', { name: 'Automations', exact: true }).click()
  await page.getByRole('button', { name: 'Inspect schedule Weekly delivery review' }).click()
  await expect(page.getByText('Recent checks', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Inspect workflow Weekly delivery review' }).click()
  await expect(page.getByText('Workflow runs', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Inspect Slack monitoring' }).click()
  await expect(page.getByText('Mention history', { exact: true })).toBeVisible()
})

test('new work refreshes over the revision stream and revocation clears private content', async ({
  app,
  page,
}) => {
  await page.goto(app.origin + '/console')
  await expect(page.getByText('Pair this device', { exact: true })).toBeVisible()
  await paired(page, app)
  await page.reload()
  await expect(page.getByText('Live', { exact: false }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Trace|Coinbase/ }).first()).toBeVisible()
  const headers = { origin: app.origin }
  const title = 'Confirm dispatch to shipping'
  const created = await page.request.post(app.origin + '/api/commands', {
    headers,
    data: {
      requestId: 'new-operations-dispatch',
      command: { type: 'task.create', title, botId: 'planner' },
    },
  })
  expect(created.status()).toBe(200)
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Operations' })
  await nav.getByRole('link', { name: 'Agents', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Agent roster' })).toBeVisible()
  const ended = await page.request.delete(app.origin + '/api/session', { headers })
  expect(ended.status()).toBe(200)
  await expect(page.getByText('Pair this device', { exact: true })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(app.origin + '/console')
  await expect(page.getByText('Pair this device', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open Piteser' })).toHaveAttribute(
    'href',
    '/#console/work',
  )
  await expect(page.getByText(title)).toHaveCount(0)
  await expect(page.getByText(/Coinbase/)).toHaveCount(0)
})

test('dashboard navigation, thread source and detail panels fit narrow screens', async ({
  app,
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await paired(page, app)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(app.origin + '/console')
  const navigation = page.getByRole('navigation', { name: 'Operations' })
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 820 })
    for (const key of domains) {
      await navigation.getByRole('link', { name: new RegExp('^' + key + '$', 'i') }).click()
      const active = navigation.locator('[aria-current="page"]')
      await expect(active).toHaveAttribute('href', domainPath(key))
      await expect(page.getByRole('button', { name: 'Refresh data' })).toBeEnabled()
      await expect(page.getByRole('main')).not.toContainText('Loading')
      await fit(page)
      if (key === 'intake') {
        await page
          .getByRole('navigation', { name: 'Arrivals' })
          .getByRole('button', { name: /Did the specialist finish/ })
          .click()
        await page.getByLabel('Raw source').click()
        await expect(page.getByText('originalText', { exact: true })).toBeVisible()
        await fit(page)
      }
      if (key === 'work') {
        await page.getByRole('button', { name: 'Timeline', exact: true }).click()
        await expect(
          page.getByRole('link', { name: /Open trace for The FillX 5xx/ }),
        ).toContainText('Slack delivery unconfirmed')
        await fit(page)
        await page.getByRole('button', { name: /FillX 5xx/ }).click()
        const details = page.getByRole('dialog', { name: 'Work details' })
        await expect(details).toContainText('1 unconfirmed')
        await expect(details).toContainText('1 confirmed')
        await expect(details.getByRole('link', { name: /Delivery events · [1-9]/ })).toBeVisible()
        await fit(page)
        await details.getByRole('button', { name: 'Close', exact: true }).click()
        await expect(details).toBeHidden()
      }
    }
  }
  expect(errors).toEqual([])
})

test('outgoing replies open the correct destination and expose request health', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await paired(page, app)
  await page.goto(app.origin + '/console')
  await expect(page.getByText('Demo', { exact: true })).toBeVisible()
  const queue = page.getByRole('region', { name: 'Outgoing replies' })
  const unconfirmed = queue.getByRole('link', { name: /#fillx-ops/ })
  await expect(unconfirmed).toContainText('1 unconfirmed')
  await expect(queue.getByRole('link', { name: /#cashmine-connect/ })).toContainText('1 failed')
  const target = new URL((await unconfirmed.getAttribute('href'))!, app.origin)
  await unconfirmed.click()
  await expect(page).toHaveURL(target.href)
  expect(target.searchParams.get('stage')).toBe('delivery')
  await expect(page.getByRole('heading', { name: /Slack thread/ })).toContainText('#fillx-ops')
  await expect(page.getByRole('region', { name: 'Event history' })).toContainText('Slack')
  const service = page.getByRole('complementary', { name: 'Dashboard API health' })
  const measurements = service.getByRole('list', { name: 'HTTP requests by endpoint' })
  await expect(measurements.getByRole('listitem')).toHaveCount(domains.length)
  await expect(measurements.locator('a[href="/console"]')).toContainText('200')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(measurements).toBeHidden()
  await service.getByRole('button', { name: 'Endpoint measurements' }).click()
  await expect(measurements).toBeVisible()
  await fit(page)
  await service.getByRole('link', { name: 'Check access in Tools' }).click()
  await expect(page.getByRole('region', { name: 'Tool inventory' })).toBeVisible()
})

test('each release links its own X outcome across Automations, Work and Activity', async ({
  page,
  app,
}) => {
  await paired(page, app)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(app.origin + '/console/automations/')
  await page.getByRole('searchbox', { name: 'Search automations' }).fill('releases')
  await page.getByRole('button', { name: 'Inspect CashMine releases on X' }).click()
  await expect(page.getByText('X confirmed publication.')).toBeVisible()
  await page.getByRole('button', { name: 'Inspect FillX releases on X' }).click()
  const row = page.getByRole('listitem').filter({ hasText: 'FillX v0.4.70 on X' })
  await expect(row).toContainText('Delivery unconfirmed')
  await fit(page)
  await row.getByRole('link', { name: 'Work', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Work details' })
  await expect(details).toContainText('FillX v0.4.70 on X')
  await expect(details).toContainText('Blocked')
  await expect(details.getByRole('link', { name: 'Intake', exact: true })).toHaveCount(0)
  await details.getByRole('link', { name: 'Trace', exact: true }).click()
  await expect(page.getByText('X delivery unconfirmed', { exact: true })).toBeVisible()
  await expect(page.getByText('X post confirmed', { exact: true })).toHaveCount(0)
  await fit(page)
})

test('a scheduled check opens its pending brief and event triggers stay off the calendar', async ({
  page,
  app,
}) => {
  await paired(page, app)
  await page.goto(app.origin + '/console/automations/')
  const calendar = page.getByRole('region', { name: 'Upcoming scheduled checks' })
  await expect(calendar.getByRole('button')).toHaveCount(3)
  await expect(calendar).not.toContainText('FillX incident review')
  const daily = calendar.getByRole('button', { name: 'View schedule NEP2 price coverage' })
  await expect.poll(() => daily.locator('time').count()).toBeGreaterThanOrEqual(6)
  await daily.click()
  await expect(
    page.getByRole('button', { name: 'Inspect schedule NEP2 price coverage' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(
    page.getByText('List assets missing a fresh sample quote.', { exact: true }),
  ).toBeVisible()
  await calendar.getByRole('button', { name: 'View schedule Weekly delivery review' }).click()
  await page.getByRole('link', { name: 'Open brief' }).click()
  const dialog = page.getByRole('dialog', { name: 'Work details' })
  await expect(dialog).toContainText('Weekly delivery review')
  await expect(dialog).toContainText('Brief ready for review')
  expect(new URL(page.url()).searchParams.get('kind')).toBe('question')
})

test('an event rule links the original failure and the separate investigation', async ({
  app,
  page,
}) => {
  await paired(page, app)
  await page.goto(app.origin + '/console/automations/')
  await page.getByRole('button', { name: 'Inspect schedule FillX incident review' }).click()
  await expect(page.getByText('Private run started', { exact: true })).toBeVisible()
  const trigger = page.getByRole('link', { name: 'Triggering task' })
  const href = await trigger.getAttribute('href')
  await page.getByRole('link', { name: 'Intake', exact: true }).last().click()
  const source = page.getByLabel('Selected arrival')
  await expect(source).toContainText('Private research started automatically')
  await expect(source.getByRole('link', { name: 'Triggering task' })).toHaveAttribute('href', href!)
  await expect(source.getByRole('link', { name: 'Open work' })).toHaveAttribute(
    'href',
    /kind=discussion/,
  )
  await source.getByRole('link', { name: 'Triggering task' }).click()
  const task = page.getByRole('dialog', { name: 'Work details' })
  await expect(task).toContainText('Collect the latest FillX error samples')
  await expect(task).toContainText('Assignment failed')
  await task.getByRole('button', { name: /Triggered.*FillX incident review/ }).click()
  await expect(task).toContainText('Automatic private run')
  await expect(
    task.getByRole('button', { name: /Triggered by.*Collect the latest FillX/ }),
  ).toBeVisible()
  const selected = new URL(page.url()).searchParams.get('id')
  const ids = task.locator('details').filter({ hasText: 'Record IDs' })
  await expect(ids.locator('dl')).toBeHidden()
  await ids.locator('summary').click()
  await expect(ids.locator('dl')).toContainText(selected!)
  await task.getByRole('link', { name: /Execution events · [1-9]/ }).click()
  await expect(page.getByLabel('Activity stage')).toHaveValue('execution')
  expect(new URL(page.url()).searchParams.get('id')).toBe(selected)
})
