import { expect, test as base, type Page } from '@playwright/test'
import type { Discussion, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const report = (page: Page, author: string) =>
  page.getByRole('article', { name: 'Comment by ' + author, exact: true })

test.beforeEach(async ({ page, app }) => {
  await app.restart({ specialists: true })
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

test('Piteser suggests a team, runs the approved brief and saves the summary on the Board', async ({
  page,
  app,
}) => {
  await button(page, 'Delegate').click()
  const start = button(page, 'Start delegation')
  await expect(start).toBeDisabled()
  const title = 'CashMine weekly analytics'
  const body = 'Find the sender and review the migration risks.'
  await page.getByLabel('Title', { exact: true }).fill(title)
  await page.getByLabel('Brief', { exact: true }).fill(body)
  const engineer = button(page, 'CashMine Engineer')
  const maintainer = button(page, 'CashMine Maintainer')
  const fillx = button(page, 'FillX Engineer')
  await expect(engineer).toHaveAttribute('aria-pressed', 'true')
  await expect(maintainer).toHaveAttribute('aria-pressed', 'true')
  await expect(fillx).toHaveAttribute('aria-pressed', 'false')
  await expect(engineer).toContainText('Cashmine-ai/cashmine')
  await expect(engineer).toContainText('AWS read-only')
  await expect(maintainer).not.toContainText('AWS')
  await fillx.click()
  await expect(button(page, 'Planner')).toBeDisabled()
  await expect(engineer).toContainText('AWS off for mixed teams')
  await button(page, 'Use Piteser’s picks').click()
  await expect(fillx).toHaveAttribute('aria-pressed', 'false')
  const dispatch = page.waitForRequest(app.origin + '/api/commands')
  await start.click()
  expect((await dispatch).postDataJSON().command).toMatchObject({
    type: 'discussion.delegate',
    create: { title, body },
    specialists: [{ id: 'cashmine-engineer' }, { id: 'cashmine-maintainer' }],
    coordinator: { id: 'piteser' },
  })
  await expect(page.getByText('Summary ready')).toBeVisible()
  await expect(report(page, 'CashMine Engineer')).toContainText('Specialist report')
  await expect(report(page, 'CashMine Maintainer')).toContainText('builds on CashMine Engineer')
  await expect(button(page, 'Ask agents to reply')).toHaveCount(0)
  await page.reload()
  await button(page, 'View summary').click()
  await expect(report(page, 'Piteser')).toBeFocused()
  await expect(report(page, 'Piteser')).toContainText('builds on CashMine Maintainer')
  await expect(button(page, 'Discuss post with agents')).toBeEnabled()
})

test('delegate an existing post across Duo rotations and stop a running specialist', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await expect(button(page, 'Delegate')).toBeInViewport({ ratio: 1 })
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill('Pause meeting plan')
  await page.getByLabel('Post body').fill('Review the FillX release checklist.')
  await button(page, 'Publish post').click()
  await expect(button(page, 'Back to Board')).toBeVisible()
  await button(page, 'Delegate').click()
  const start = button(page, 'Start delegation')
  const engineer = button(page, 'FillX Engineer')
  await expect(engineer).toHaveAttribute('aria-pressed', 'true')
  await expect(engineer).toContainText('FillX-io/fillx_backend')
  await engineer.click()
  await expect(start).toBeDisabled()
  await engineer.click()
  const reviewer = button(page, 'Reviewer')
  await reviewer.click()
  for (const [width, height] of [
    [466, 678],
    [951, 503],
    [669, 951],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(start).toBeInViewport({ ratio: 1 })
    await expect(engineer).toHaveAttribute('aria-pressed', 'true')
    expect(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    )
  }
  const dispatch = page.waitForRequest(app.origin + '/api/commands')
  await start.click()
  const command = (await dispatch).postDataJSON().command
  expect(command).toMatchObject({
    type: 'discussion.delegate',
    specialists: [{ id: 'fillx-engineer' }, { id: 'reviewer' }],
  })
  expect(command).not.toHaveProperty('create')
  await expect(page.getByText('FillX Engineer is working…')).toBeVisible()
  await expect(button(page, 'Delegate')).toBeDisabled()
  await button(page, 'Stop delegation').click()
  await expect(page.getByText('Delegation stopped')).toBeVisible()
  await button(page, 'Restart').click()
  await expect(page.getByRole('dialog', { name: 'Delegate work' })).toBeVisible()
  await expect(engineer).toHaveAttribute('aria-pressed', 'true')
  await expect(reviewer).toHaveAttribute('aria-pressed', 'true')
})

test('a selected owner comment can start a fresh read-only delegation', async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill('CashMine API')
  await page.getByLabel('Post body').fill('Check the pricing endpoint.')
  await button(page, 'Publish post').click()
  await button(page, 'Comment').click()
  await page
    .getByRole('textbox', { name: 'Comment', exact: true })
    .fill('Also check the web sign-in.')
  await button(page, 'Post comment').click()
  await button(page, 'Research with this comment').click()
  const dialog = page.getByRole('dialog', { name: 'Delegate work' })
  await expect(dialog).toContainText('Also check the web sign-in.')
  await expect(dialog).not.toContainText('AWS read-only')
  await expect(button(page, 'Review private patch')).toHaveCount(0)
  const submission = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Start delegation').click()
  expect((await submission).postDataJSON().command).toMatchObject({
    type: 'discussion.delegate',
    ownerCommentId: expect.any(String),
    specialists: [{ id: 'cashmine-engineer' }, { id: 'cashmine-maintainer' }],
  })
  await expect(page.getByText('Summary ready')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Replies to you' })).toContainText(
    'CashMine Engineer',
  )
})

test('a private CashMine delegation discloses live sources and shows the recorded results', async ({
  page,
}) => {
  // Supply the optional host capabilities and receipts without calling either service.
  await page.addInitScript(() => {
    const request = window.fetch.bind(window)
    window.fetch = async (path, init) => {
      const response = await request(path, init)
      if (typeof path !== 'string') return response
      if (path === '/api/state') {
        const state: Workspace = await response.json()
        Object.assign(state.specialistScopes!['cashmine-maintainer']!, { github: true, cup: true })
        return Response.json(state)
      }
      if (!path.startsWith('/api/discussions/')) return response
      const post: Discussion = await response.json()
      const report = post.comments.find((c) => c.author?.name === 'CashMine Maintainer')
      if (report) {
        const checkedAt = '2026-12-29T11:22:00.000Z'
        report.projectRead = 'checked'
        report.projectChecks = [
          {
            checked: 0,
            unavailable: 0,
            snapshots: [],
            observations: 0,
            cloud: 'skipped',
            github: {
              status: 'ok',
              checkedAt,
              numbers: [42],
              example: { commissionSharePercent: '80', totalSavingsPercent: '60' },
            },
            cup: {
              status: 'ok',
              checkedAt,
              verified: {
                approvedAt: checkedAt,
                commissionSharePercent: '80',
                laterProposal: false,
                settlements: 2,
                matching: 2,
                creditRecorded: true,
                pendingCupWork: false,
                deliveredCupClaim: false,
              },
            },
          },
        ]
      }
      return Response.json(post)
    }
  })
  await page.reload()
  await button(page, 'Delegate').click()
  await page.getByLabel('Title', { exact: true }).fill('CashMine Coinbase approval')
  await page.getByLabel('Brief', { exact: true }).fill('Check the Cup settlement and rate.')
  const dialog = page.getByRole('dialog', { name: 'Delegate work' })
  await expect(dialog).toContainText('CashMine on GitHub and Coinbase Cup on AWS')
  await button(page, 'FillX Engineer').click()
  await expect(dialog).not.toContainText('Coinbase Cup on AWS')
  await button(page, 'FillX Engineer').click()
  await button(page, 'Start delegation').click()
  await expect(page.getByText('Summary ready')).toBeVisible()
  const summary = report(page, 'Piteser')
  await summary.getByText('What was checked').click()
  await expect(summary).toContainText('CashMine on GitHub · Checked')
  await expect(summary).toContainText('60% total member savings against standard fees')
  await expect(summary).toContainText('Coinbase Cup on AWS · Nov 2026 · Checked')
  await expect(summary).toContainText('80% of eligible commission received by CashMine')
  await expect(summary).toContainText('2 of 2 settlements matched')
  await expect(summary).toContainText('Credit recorded · No delivered claim recorded')
  await expect(summary.getByRole('link', { name: '#42' })).toHaveAttribute(
    'href',
    'https://github.com/Cashmine-ai/cashmine/issues/42',
  )
  await expect(summary.locator('time[datetime="2026-12-29T11:22:00.000Z"]')).toHaveCount(2)
})
