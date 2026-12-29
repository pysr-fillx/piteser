import { readFile } from 'node:fs/promises'
import { expect, test as base, type Page } from '@playwright/test'
import type { Discussion, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeEach(async ({ page, app }) => {
  await app.restart({ specialists: true })
  await page.setViewportSize({ width: 402, height: 874 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await sidebar(page, 'Board')
  await button(page, 'Delegate').click()
})

test('Board replies lead with a takeaway and keep the full report available on demand', async ({
  page,
  app,
}) => {
  await page.getByLabel('Title', { exact: true }).fill('CashMine weekly digest handoff')
  await page.getByLabel('Brief', { exact: true }).fill('Check the weekly delivery job.')
  const start = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Start delegation').click()
  expect((await start).postDataJSON().command).not.toHaveProperty('workspace')
  await expect(page.getByText('Summary ready')).toBeVisible()

  const engineer = page.getByRole('article', { name: 'Comment by CashMine Engineer' })
  const maintainer = page.getByRole('article', { name: 'Comment by CashMine Maintainer' })
  const show = engineer.getByRole('button', { name: 'Show details' })
  const heading = engineer.getByRole('heading', { name: /Migration assessment/ })
  const takeaway = engineer.getByText(/Weekly sender unverified\./)
  await expect(takeaway).toBeVisible()
  await expect(engineer).not.toContainText('**')
  await expect(heading).toBeHidden()
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(maintainer).toContainText('builds on CashMine Engineer')
  await expect(maintainer.getByRole('button', { name: 'Show details' })).toHaveCount(0)
  await button(page, 'View summary').click()
  const summary = page.getByRole('article', { name: 'Comment by Piteser' })
  await expect(summary).toBeFocused()
  await expect(summary.getByText('Keep the weekly post active.', { exact: true })).toBeVisible()
  await expect(summary).not.toContainText('Check the scheduler')

  await show.click()
  const hide = engineer.getByRole('button', { name: 'Hide details' })
  await expect(hide).toHaveAttribute('aria-expanded', 'true')
  await expect(heading).toBeVisible()
  await expect(engineer.getByRole('link', { name: 'schedule' })).toHaveAttribute(
    'href',
    'https://example.test/schedule',
  )
  for (const [width, height, right] of [
    [466, 678, 84],
    [669, 951, 0],
    [951, 669, 84],
    [320, 568, 0],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      (inset) => document.documentElement.style.setProperty('--right', inset + 'px'),
      right,
    )
    await hide.scrollIntoViewIfNeeded()
    await expect(hide).toBeInViewport({ ratio: 1 })
    expect(await engineer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (width < 760) {
      // The portrait foldable should only have the Board gutter, even above 620px.
      const comment = (await engineer.boundingBox())!
      expect(comment.x).toBeGreaterThanOrEqual(0)
      expect(comment.x + comment.width).toBeLessThanOrEqual(width - right)
      expect(comment.width).toBeGreaterThanOrEqual(width - right - 32)
    }
  }
  await hide.click()
  await expect(heading).toBeHidden()
  const quote = await takeaway.innerText()
  await engineer.getByRole('button', { name: 'Reply' }).click()
  await expect(page.getByRole('dialog').locator('blockquote')).toHaveText(quote)
  const body = '**My notes**\n' + 'Wait for a verified delivery before switching. '.repeat(4).trim()
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(body)
  await button(page, 'Post reply').click()
  // The editor already contains this text. Wait for the saved reply before reloading.
  const saved = page
    .getByRole('article', { name: 'Comment by you' })
    .getByText(body, { exact: true })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(saved).toBeVisible()

  // Earlier releases saved only the full Markdown.
  await page.addInitScript(() => {
    const request = window.fetch.bind(window)
    window.fetch = async (path, init) => {
      const response = await request(path, init)
      if (typeof path !== 'string' || !path.startsWith('/api/discussions/')) return response
      const post: Discussion = await response.json()
      for (const comment of post.comments) delete comment.takeaway
      return Response.json(post)
    }
  })
  await page.reload()
  await expect(saved).toBeVisible()
  await expect(takeaway).toHaveText(quote)
  await expect(show).toHaveAttribute('aria-expanded', 'false')
})

test('a private patch requires fresh approval for the selected source, team and brief', async ({
  page,
  app,
}) => {
  await page.getByLabel('Title', { exact: true }).fill('CashMine digest')
  const brief = page.getByRole('textbox', { name: 'Brief', exact: true })
  await brief.fill('Check the delivery day.')
  const consent = page.getByRole('checkbox', { name: 'Allow these files for this run' })
  const review = button(page, 'Review private patch')
  await expect(review).toHaveAttribute('aria-expanded', 'false')
  await expect(consent).toHaveCount(0)
  await review.click()
  const workspace = {
    repo: 'Cashmine-ai/cashmine',
    sha: 'a'.repeat(40),
    root: 'jobs/digest',
    files: ['send.mjs', 'send.test.mjs'],
  }
  const access = page.getByRole('group', { name: 'Private patch · optional' })
  for (const value of [workspace.repo, workspace.sha, workspace.root, ...workspace.files])
    await expect(access.getByText(value, { exact: true })).toBeVisible()
  await expect(access).toContainText('CashMine Engineer')
  await expect(access).toContainText('Test files with credential markers stay on the host.')
  await expect(access).toContainText('Node tests run offline.')
  await expect(consent).not.toBeChecked()
  await consent.check()
  await review.click()
  await expect(button(page, 'Start delegation')).toBeEnabled()
  await review.click()
  await expect(consent).not.toBeChecked()
  await consent.check()
  await button(page, 'FillX Engineer').click()
  await expect(review).toHaveCount(0)
  await button(page, 'Use Piteser’s picks').click()
  await review.click()
  await expect(consent).not.toBeChecked()
  await consent.check()
  await brief.fill('Move the digest to Monday.')
  await expect(consent).not.toBeChecked()
  await consent.check()
  const start = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Start patch and tests').click()
  expect((await start).postDataJSON().command.workspace).toEqual(workspace)
  await expect(page.getByText('Summary ready')).toBeVisible()
  const engineer = page.getByRole('article', { name: 'Comment by CashMine Engineer' })
  await expect(engineer.getByText('Draft ready. 1 test passed offline.')).toBeVisible()
  await expect(button(page, 'Download patch')).toHaveCount(0)
  await engineer.getByRole('button', { name: 'Show details' }).click()
  const diff = engineer.getByLabel('Private patch')
  const proof = engineer.getByRole('region', { name: 'Draft verification' })
  await expect(proof).toContainText('Baseline')
  await expect(proof).toContainText('Draft 1')
  await expect(proof).toContainText('1 passed · 0 failed')
  await expect(proof).toContainText('Nothing was applied or published.')
  await expect(diff).toContainText("-export const day = 'Tue'")
  await expect(diff).toContainText("+export const day = 'Mon'")
  const download = page.waitForEvent('download')
  await button(page, 'Download patch').click()
  const file = await download
  expect(file.suggestedFilename()).toBe('piteser.patch')
  expect(await readFile(await file.path(), 'utf8')).toBe(await diff.textContent())
  await button(page, 'Delegate').click()
  await expect(review).toHaveAttribute('aria-expanded', 'false')
  await review.click()
  await expect(consent).not.toBeChecked()
  await expect(button(page, 'Start delegation')).toBeEnabled()
  await consent.check()
  const restart = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Start patch and tests').click()
  expect((await restart).postDataJSON().command).toMatchObject({
    workspace,
    reviewedBrief: { title: 'CashMine digest', body: 'Move the digest to Monday.' },
  })
  await expect(page.getByRole('article', { name: 'Comment by CashMine Engineer' })).toHaveCount(2)
})

test('a model coming online cannot join an already approved patch', async ({ page, app }) => {
  const state: Workspace = await (await page.request.get(app.origin + '/api/state')).json()
  const bot = state.bots.find((item) => item.id === 'cashmine-maintainer')!
  const update = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: {
      requestId: crypto.randomUUID(),
      command: { type: 'bot.update', ...bot, provider: 'codeo', model: 'gpt-6.3-astra' },
    },
  })
  expect(update.ok()).toBe(true)
  await app.restart({ specialists: true, codeo: false })
  await page.reload()
  await button(page, 'Delegate').click()
  await page.getByLabel('Title', { exact: true }).fill('CashMine digest')
  await page.getByLabel('Brief', { exact: true }).fill('Move the digest to Monday.')
  const maintainer = button(page, 'CashMine Maintainer')
  await expect(maintainer).toBeDisabled()
  await button(page, 'Review private patch').click()
  await page.getByRole('checkbox', { name: 'Allow these files for this run' }).check()
  await app.restart({ specialists: true })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(maintainer).toBeEnabled()
  await expect(maintainer).toHaveAttribute('aria-pressed', 'false')
  const start = page.waitForRequest(app.origin + '/api/commands')
  await button(page, 'Start patch and tests').click()
  expect((await start).postDataJSON().command.specialists).toMatchObject([
    { id: 'cashmine-engineer' },
  ])
  await expect(page.getByText('Summary ready')).toBeVisible()
})

test('host evidence and line comments stay with the reviewed draft until the owner stages a new brief', async ({
  page,
  app,
}) => {
  await page.getByLabel('Title', { exact: true }).fill('CashMine digest')
  await page.getByLabel('Brief', { exact: true }).fill('Move the digest to Monday.')
  await button(page, 'Review private patch').click()
  const consent = page.getByRole('checkbox', { name: 'Allow these files for this run' })
  await consent.check()
  await button(page, 'Start patch and tests').click()
  await expect(page.getByText('Summary ready')).toBeVisible()
  const summary = page.getByRole('article', { name: 'Comment by Piteser' })
  await summary.getByText('What was checked', { exact: true }).click()
  const evidence = summary.locator('details')
  await expect(evidence).toContainText('CashMine Engineer · cod')
  await expect(evidence).toContainText('64 of 140 candidate files inspected')
  await expect(evidence).toContainText('1 unavailable or incomplete')
  await expect(evidence).toContainText('CloudWatch skipped')
  await expect(evidence).toContainText('Offline tests · Cashmine-ai/cashmine · aaaaaaaaaa')
  await expect(evidence).toContainText('Baseline · 0 passed · 1 failed')
  await expect(evidence).toContainText('Draft 1 · 1 passed · 0 failed')
  await expect(evidence).toContainText('Slack delivery · Skipped')
  const engineer = page.getByRole('article', { name: 'Comment by CashMine Engineer' }).first()
  await engineer.getByRole('button', { name: 'Show details' }).click()
  const diff = engineer.getByLabel('Private patch', { exact: true })
  const original = await diff.textContent()
  const line = engineer.getByRole('button', {
    name: 'Comment on added line 1 in jobs/digest/send.mjs',
  })
  await line.click()
  const text = 'Please confirm the timezone before publishing.'
  await engineer.getByRole('textbox', { name: 'Private line comment', exact: true }).fill(text)
  const sent: string[] = []
  page.on('request', (request) => {
    if (request.url() === app.origin + '/api/commands')
      sent.push(request.postDataJSON().command.type)
  })
  await button(page, 'Save privately').click()
  await expect(engineer.getByText(text, { exact: true })).toBeVisible()
  expect(await diff.textContent()).toBe(original)
  await button(page, 'Draft follow-up').click()
  const draft = page.getByRole('textbox', { name: 'Brief', exact: true })
  await expect(draft).toHaveValue(/Please confirm the timezone/)
  await expect(draft).toHaveValue(/added line 1 in jobs\/digest\/send.mjs/)
  await expect(draft).not.toHaveValue(/export const/)
  await button(page, 'Review private patch').click()
  await expect(consent).not.toBeChecked()
  await button(page, 'Close').click()
  expect(sent).toEqual(['discussion.patch_note'])
  await page.reload()
  await engineer.getByRole('button', { name: 'Show details' }).click()
  await expect(engineer.getByText(text, { exact: true })).toBeVisible()
  await button(page, 'Delegate').click()
  await button(page, 'Review private patch').click()
  await consent.check()
  await button(page, 'Start patch and tests').click()
  await expect(page.getByRole('article', { name: 'Comment by CashMine Engineer' })).toHaveCount(2)
  await expect(engineer.getByText(/Outdated draft/)).toBeVisible()
  await expect(engineer.getByRole('button', { name: 'Draft follow-up' })).toHaveCount(0)
  await expect(line).toHaveCount(0)
  await expect(engineer.getByText(text, { exact: true })).toBeVisible()
  await engineer.getByRole('button', { name: 'Remove', exact: true }).click()
  await button(page, 'Delete comment').click()
  await expect(engineer.getByText(text, { exact: true })).toHaveCount(0)
})
