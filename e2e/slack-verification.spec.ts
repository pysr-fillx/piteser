import { expect, test as base, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeEach(async ({ page, app }) => {
  await app.restart({ specialists: true, slack: true })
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
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await sidebar(page, 'Board')
})

async function delegate(page: Page, result: string) {
  await button(page, 'Delegate').click()
  await page.getByLabel('Title', { exact: true }).fill('CashMine weekly digest')
  await page.getByLabel('Brief', { exact: true }).fill('Check delivery in #digest-' + result)
  await button(page, 'Start delegation').click()
  await button(page, 'View summary').click()
  const summary = page.getByRole('article', { name: 'Comment by Piteser', exact: true })
  await expect(summary).toBeFocused()
  return summary
}

test('the paired PWA shows the saved Slack post independently of the model reply', async ({
  page,
  app,
}) => {
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands')
      commands.push(request.postDataJSON().command.type)
  })
  const summary = await delegate(page, 'verified')
  const link = summary.getByRole('link', { name: 'Verified Slack post in #digest-verified' })
  const evidence = summary.getByRole('region', { name: 'Slack evidence' })
  await expect(link).toHaveAttribute(
    'href',
    'https://example.slack.com/archives/C123/p1800000000123456',
  )
  await expect(link).toHaveAttribute('rel', /noreferrer/)
  await expect(evidence).toHaveCount(0)
  // Allow the foreground read receipt to commit before reloading. Expanding
  // evidence after reload must not run the delegation or the check again.
  await expect.poll(() => commands).toEqual(['discussion.delegate', 'result.seen'])
  await expect
    .poll(async () => (await (await page.request.get(app.origin + '/api/state')).json()).unread)
    .toEqual([])
  await page.reload()
  await expect(link).toBeVisible()
  await summary.getByText('What was checked', { exact: true }).click()
  await expect(summary.getByRole('link', { name: 'Open delivery receipt' })).toHaveAttribute(
    'href',
    'https://example.slack.com/archives/C123/p1800000000123456',
  )
  await expect(summary).toContainText('scheduler execution remain unverified')
  await summary.getByRole('button', { name: 'Show details' }).click()
  await expect(evidence).toContainText('Weekly digest · #digest-verified')
  await expect(evidence).toContainText('Bot B123')
  await expect(evidence.locator('time')).toHaveAttribute('datetime', '2027-01-15T08:00:00.123Z')
  for (const [width, height] of [
    [466, 678],
    [669, 951],
    [951, 669],
    [320, 568],
  ] as const) {
    await page.setViewportSize({ width, height })
    await link.scrollIntoViewIfNeeded()
    await expect(link).toBeInViewport({ ratio: 1 })
    expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await summary.getByRole('button', { name: 'Hide details' }).click()
  await expect(evidence).toHaveCount(0)
  await expect(link).toBeVisible()
  expect(commands).toEqual(['discussion.delegate', 'result.seen'])
})

test('the summary distinguishes missing or repeated posts from failed Slack reads', async ({
  page,
}) => {
  for (const [result, label] of Object.entries({
    not_found: 'No match',
    ambiguous: 'Multiple matches',
    no_access: 'No channel access',
    incomplete: 'Incomplete check',
    unavailable: 'Check unavailable',
  })) {
    const summary = await delegate(page, result)
    await expect(summary.getByText('Slack · ' + label, { exact: true })).toBeVisible()
    await summary.getByRole('button', { name: 'Show details' }).click()
    await expect(summary.getByRole('region', { name: 'Slack evidence' })).toContainText(
      'Expected 2027-01-15',
    )
    await expect(summary.getByRole('link')).toHaveCount(0)
    await button(page, 'Back to Board').click()
  }
})
