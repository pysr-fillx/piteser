import { test as base, expect } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
test('mobile Timeline opens the recorded conversation and reports missing host usage', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button('Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await button('New chat').click()
  await page.getByRole('textbox', { name: 'Message Piteser' }).fill('Review my agenda')
  await button('Send message').click()
  await expect(page.getByText(/You have a clear schedule/)).toBeVisible()
  await sidebar(page, 'Timeline')
  const timeline = page.getByRole('region', { name: 'Execution timeline' })
  await timeline.getByRole('button', { name: 'Chats', exact: true }).click()
  const run = timeline.locator('summary').filter({ hasText: 'Review my agenda' })
  await expect(run).toContainText('Finished')
  await run.click()
  await expect(timeline.getByText('Token usage unavailable', { exact: true })).toBeVisible()
  await button('Open conversation').click()
  await expect(page.getByText(/You have a clear schedule/)).toBeVisible()
})
