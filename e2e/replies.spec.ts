import { test as base, expect } from '@playwright/test'
import { type Fixture, serveWith } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serveWith({ operations: 'replies' }) })

test('an off-page DM keeps every attempt linked to its own message and work trace', async ({
  page,
  app,
}) => {
  const session = await page.request.post(app.origin + '/api/session', {
    data: { code: app.code() },
    headers: { origin: app.origin },
  })
  expect(session.ok()).toBeTruthy()
  await page.goto(app.origin + '/console')
  const queue = page.getByRole('region', { name: 'Outgoing replies' })
  await page.getByRole('link', { name: 'Outgoing replies across all matching work' }).click()
  await expect(queue).toBeFocused()
  await expect(queue).toBeInViewport()
  await expect(queue.getByRole('link', { name: /Telegram DM/ }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Check receipt/ })).toHaveCount(0)
  await page.getByLabel('Source', { exact: true }).selectOption('telegram')
  await expect(queue).toContainText('6 unconfirmed')
  await expect(queue).toContainText('1 failed')
  const messages = queue.getByRole('link', { name: /Telegram DM/ })
  await expect(messages).toHaveCount(6)
  const links = await messages.evaluateAll((rows) => rows.map((row) => row.getAttribute('href')))
  expect(new Set(links).size).toBe(6)
  expect(new Set(await messages.allTextContents()).size).toBe(6)
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width)
    await expect
      .poll(() => queue.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(0)
  }
  await queue.getByRole('button', { name: 'Next replies' }).click()
  await expect(queue).toContainText('7–7 of 7')
  await expect(messages).toHaveCount(1)
  await expect(messages).toContainText('1 failed')
  const failed = await messages.getAttribute('href')
  expect(links).not.toContain(failed)
  const trace = new URL(
    (await queue.getByRole('link', { name: 'Trace' }).getAttribute('href'))!,
    app.origin,
  )
  expect(trace.searchParams.get('stage')).toBe('delivery')
  expect(trace.searchParams.get('attempt')).toBe(
    new URL(failed!, app.origin).searchParams.get('entry'),
  )
  await messages.click()
  const source = page.getByLabel('Selected arrival')
  await expect(source).toContainText('Check receipt 1')
  const related = source.getByRole('region', { name: 'Related work' })
  await expect(related).toContainText('1 failed')
  await expect(related).not.toContainText('unconfirmed')
  await source.getByRole('link', { name: 'Open work' }).click()
  const details = page.getByRole('dialog', { name: 'Work details' })
  await expect(details).toContainText('6 unconfirmed')
  await expect(details).toContainText('1 failed')
  await expect(details).toContainText('1 confirmed')
  expect(new URL(page.url()).searchParams.get('id')).toBe(trace.searchParams.get('id'))
  const check = details.getByRole('link', { name: 'Check unconfirmed reply' })
  await expect(check).toHaveAttribute('href', links[0]!)
  await check.click()
  await expect(related).toContainText('1 unconfirmed')
  await expect(related).not.toContainText('1 failed')
  await page.goto(trace.href)
  const history = page.getByRole('region', { name: 'Event history' })
  await expect(page.getByRole('link', { name: 'View source' })).toHaveAttribute('href', failed!)
  await expect(history.getByText('Direct reply unconfirmed', { exact: true })).toHaveCount(0)
  await expect(history.getByText('Direct reply failed', { exact: true })).toHaveCount(1)
  await expect(history.locator('a[href="' + failed + '"]')).toHaveCount(2)
  await page.getByRole('button', { name: 'All deliveries for this work' }).click()
  await expect(history.getByText('Direct reply unconfirmed', { exact: true })).toHaveCount(6)
  trace.searchParams.set('attempt', 'missing')
  await page.goto(trace.href)
  await expect(page.getByText('Reply unavailable')).toBeVisible()
  await expect(history).toHaveCount(0)
})
