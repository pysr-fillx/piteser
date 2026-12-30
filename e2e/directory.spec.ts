import { test as base, expect, type Page } from '@playwright/test'
import { serveWith, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({
  app: serveWith({ specialists: true, mentions: true, autoBoard: true, decisions: true }),
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('the agent and tool directories agree about project knowledge, limits and owner-only actions', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(new URL(req.url()).pathname)
  })
  await sidebar(page, 'Manage bots')
  const dialog = page.getByRole('dialog', { name: 'Agents', exact: true })
  await expect(dialog).toBeVisible()
  const search = dialog.getByLabel('Find an agent')
  await search.fill('Cashmine-ai/cashmine')
  await expect(dialog.getByRole('button', { name: /^Access for / })).toHaveCount(2)
  await button(page, 'Access for CashMine Engineer').click()
  const engineer = page.getByRole('region', { name: 'CashMine Engineer access' })
  await expect(engineer).toContainText('Cashmine-ai/cashmine')
  await expect(engineer).toContainText('AWS CloudWatch')
  await expect(engineer).not.toContainText('FillX-io')
  await engineer.getByText('Private patches', { exact: true }).click()
  await expect(engineer).toContainText('2 eligible files')
  await expect
    .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  await button(page, 'Access for CashMine Maintainer').click()
  const maintainer = page.getByRole('region', { name: 'CashMine Maintainer access' })
  await expect(maintainer).toContainText('Cashmine-ai/cashmine')
  await expect(maintainer).not.toContainText('Private patches')
  await expect(maintainer).not.toContainText('AWS CloudWatch')
  await search.fill('Piteser')
  await button(page, 'Access for Piteser').click()
  const coordinator = page.getByRole('region', { name: 'Piteser access' })
  await expect(coordinator).toContainText('GitHub')
  await expect(coordinator).not.toContainText('AWS CloudWatch')
  await expect(coordinator).not.toContainText('Cashmine-ai/cashmine')
  await button(page, 'Close').click()
  await sidebar(page, 'Tools')
  await expect(button(page, 'Agent directory')).toBeVisible()
  const find = page.getByLabel('Find tools or agents')
  await find.fill('cloudwatch')
  const catalog = page.getByRole('region', { name: 'Agent tool access' })
  await button(page, 'Who can use AWS CloudWatch').click()
  await expect(catalog.getByRole('listitem')).toHaveText(['CashMine Engineer'])
  await expect(catalog).not.toContainText('CashMine Maintainer')
  await find.fill('CashMine Maintainer')
  await expect(button(page, 'Who can use AWS CloudWatch')).toHaveCount(0)
  await button(page, 'Who can use Project snapshots').click()
  await expect(catalog.getByRole('listitem')).toContainText(['CashMine Maintainer'])
  await find.fill('Notion')
  await button(page, 'Who can use Notion').click()
  await expect(catalog).toContainText('No agent has access')
  await find.clear()
  await expect(button(page, 'Channel files')).toBeVisible()
  await expect(button(page, 'Telegram · Scribe')).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320)
  expect(writes).toEqual([])
})
