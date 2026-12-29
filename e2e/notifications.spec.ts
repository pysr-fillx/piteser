import { test as base, expect, type Page } from '@playwright/test'
import type { NotificationPreferences } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function pair(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
}

test('quiet hours and the digest stay on this phone, and can be changed without enabling push', async ({
  page,
  app,
  browser,
}) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await pair(page, app)
  await sidebar(page, 'Tools')
  await button(page, 'Settings').click()
  const options = page.locator('details').filter({ hasText: 'Quiet hours and morning digest' })
  await options.locator('summary').click()
  const quiet = options.getByRole('checkbox', { name: 'Quiet hours' })
  const morning = options.getByRole('checkbox', { name: 'Morning digest' })
  await quiet.check()
  await morning.check()
  await options.getByLabel('Quiet from').fill('07:00')
  await expect(options.getByRole('alert')).toContainText('different start and end')
  await options.getByLabel('Quiet from').fill('21:30')
  await options.getByLabel('Daily check').fill('08:15')
  await options.getByLabel('Time zone').fill('Asia/Bangkok')
  const save = button(page, 'Save notification preferences')
  await save.click()
  await expect(options).toContainText('Next check')
  await expect(options).toContainText('Digest at 08:15')
  expect(await options.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  )
  expect(await (await page.request.get(app.origin + '/api/notifications')).json()).toMatchObject({
    subscribed: false,
  })
  const other = await browser.newPage()
  try {
    await pair(other, app)
    const result = await other.request.get(app.origin + '/api/notifications/preferences')
    expect(await result.json()).toMatchObject({ settings: null, summary: null })
  } finally {
    await other.close()
  }
  await page.reload()
  await expect(button(page, 'Settings')).toBeVisible()
  await button(page, 'Settings').click()
  await options.locator('summary').click()
  await expect(quiet).toBeChecked()
  await expect(options.getByLabel('Quiet from')).toHaveValue('21:30')
  await options.getByLabel('Time zone').fill('Unknown/Invalid')
  await expect(save).toBeDisabled()
  await quiet.uncheck()
  await morning.uncheck()
  await save.click()
  await expect(options).toContainText('Digest off')
  await expect(options).not.toContainText('Next check')
})

test('the paired Inbox renders a private digest and preserves failed push status', async ({
  app,
  page,
}) => {
  const at = Date.now()
  const sample: NotificationPreferences = {
    settings: { timeZone: 'Asia/Bangkok', quiet: null, digestAt: '08:00' },
    last: { at, outcome: 'ready' },
    nextAt: at + 86400000,
    failedPushAt: at,
    summary: {
      at,
      from: at - 86400000,
      counts: { replies: 3, board: 1, failures: 2 },
      delivery: 'failed',
    },
  }
  // WebKit can bypass Playwright routes after the worker takes control.
  // Only the private summary is synthetic. Pairing and Inbox use the host.
  await page.addInitScript((preferences) => {
    const request = window.fetch.bind(window)
    window.fetch = async (...args) => {
      if (args[0] === '/api/notifications/preferences' && (args[1]?.method ?? 'GET') === 'GET')
        return Response.json(preferences)
      return request(...args)
    }
  }, sample)
  await pair(page, app)
  await button(page, 'Inbox').click()
  const summary = page.locator('details').filter({ hasText: 'Morning digest' })
  await summary.locator('summary').click()
  await expect(summary).toContainText('Chat replies3')
  await expect(summary).toContainText('Board summaries1')
  await expect(summary).toContainText('Alert delivery failed')
})
