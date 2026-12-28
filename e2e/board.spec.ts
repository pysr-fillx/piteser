import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const comment = (page: Page, author: string) =>
  page.getByRole('article', { name: 'Comment by ' + author, exact: true })

async function open(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await sidebar(page, 'Board')
  await expect(button(page, 'New post')).toBeVisible()
}
async function create(page: Page, title: string) {
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill(title)
  await expect(button(page, 'Publish post')).toBeDisabled()
  await page.getByLabel('Post body').fill('How should we plan the first week?')
  await button(page, 'Publish post').click()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
}
async function submitComment(page: Page, text: string, reply = false) {
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(text)
  await button(page, reply ? 'Post reply' : 'Post comment').click()
  await expect(page.getByText(text, { exact: true })).toBeVisible()
}

test('private board posts, comment threads, voting, sort order and confirmed deletion', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await open(page, app)
  await create(page, 'First week')
  await button(page, 'Upvote post').click()
  await expect(button(page, 'Upvote post')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Comment').click()
  await submitComment(page, 'Try it with two volunteers.')
  await button(page, 'Reply').click()
  await submitComment(page, 'Which team should we ask?', true)
  const nested = page.getByRole('list', { name: 'Replies to you' })
  await expect(nested).toContainText('Which team should we ask?')
  const down = nested.getByRole('button', { name: 'Downvote comment' })
  await down.click()
  await expect(down).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(down).toHaveAttribute('aria-pressed', 'true')
  await down.click()
  await expect(down).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Back to Board').click()
  await create(page, 'Second week')
  await button(page, 'Back to Board').click()
  const first = page.getByRole('article').first()
  await button(page, 'New').click()
  await expect(first).toHaveAccessibleName('Second week')
  await button(page, 'Top').click()
  await expect(first).toHaveAccessibleName('First week')
  await button(page, 'Active').click()
  await expect(first).toHaveAccessibleName('Second week')
  await button(page, 'First week').click()
  await button(page, 'Delete post').click()
  await button(page, 'Cancel').click()
  await expect(nested).toBeVisible()
  await button(page, 'Delete post').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete post' }).click()
  await expect(button(page, 'New post')).toBeVisible()
  await expect(button(page, 'First week')).toHaveCount(0)
  await page.reload()
  await expect(button(page, 'Second week')).toBeVisible()
  await expect(page.evaluate(() => sessionStorage.getItem('discussion'))).resolves.toBeNull()
})

test('invite custom agents to reply to a comment across Duo display changes', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 466, height: 678 })
  await open(page, app)
  await create(page, 'Hiring plan')
  await button(page, 'Comment').click()
  await submitComment(page, 'Start with the support team.')
  await button(page, 'Ask agents to reply').click()
  const panel = page.getByRole('dialog')
  await expect(panel).toContainText('Replying to your comment')
  await panel.getByRole('button', { name: /^Planner/ }).click()
  const name = panel.getByLabel('Name', { exact: true })
  await name.fill('Reviewer')
  await expect(button(page, 'Start discussion')).toBeDisabled()
  await name.fill('Coach')
  await panel.getByLabel('Perspective').fill('Suggest a coaching plan.')
  await panel.getByRole('button', { name: /^Model ·/ }).click()
  await page.getByPlaceholder('Find a model or provider').fill('deepseek')
  await button(page, 'deepseek-v4-flash').click()
  await button(page, 'Add agent').click()
  await panel.getByRole('group', { name: 'Rounds' }).getByRole('button', { name: '2' }).click()
  await expect(panel).toContainText('Up to 6 model calls')
  await button(page, 'Start discussion').click()
  await expect(page.getByText('Discussion complete')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Replies to you' })).toContainText(
    'Coach builds on Owner and recommends a check-in.',
  )
  await expect(comment(page, 'Coach').first()).toContainText('codeo · deepseek-v4-flash')
  await expect(comment(page, 'Reviewer').first()).toContainText(
    'Reviewer builds on Coach and recommends a check-in.',
  )
  await expect(page.getByText('6 of 6 replies')).toBeVisible()
  for (const [width, height, right] of [
    [951, 669, 84],
    [466, 678, 84],
    [320, 568, 0],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      (inset) => document.documentElement.style.setProperty('--right', inset + 'px'),
      right,
    )
    const last = button(page, 'Ask agents to reply').last()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    const rect = await last.boundingBox()
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(width - right)
  }
  await button(page, 'Continue').click()
  await expect(panel).toContainText('Replying to Planner')
  await expect(panel).toContainText('Up to 6 model calls')
})

test('inviting a saved bot copies its role and model without changing the team', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await open(page, app)
  await sidebar(page, 'Tools')
  await button(page, 'Agent directory').click()
  await button(page, 'New bot').click()
  const role = 'Explain the operational risks and suggest one mitigation.'
  await page.getByLabel('Name', { exact: true }).fill('Scout')
  await page.getByLabel('Role', { exact: true }).fill(role)
  await button(page, 'Choose bot model').click()
  await button(page, 'deepseek-v4-flash').click()
  await button(page, 'Create bot').click()
  await expect(button(page, 'Edit Scout')).toBeVisible()
  await button(page, 'Close').click()
  await page.reload()
  await sidebar(page, 'Board')
  await create(page, 'Operations review')
  await button(page, 'Discuss post with agents').click()
  const panel = page.getByRole('dialog')
  await panel.getByRole('button', { name: /^Planner/ }).click()
  const picker = panel.getByRole('combobox', { name: 'Team bot' })
  await picker.selectOption({ label: 'Scout' })
  await expect(panel.getByLabel('Name', { exact: true })).toHaveValue('Scout')
  await expect(panel.getByLabel('Perspective')).toHaveValue(role)
  await expect(button(page, 'Model · deepseek-v4-flash')).toBeVisible()
  await panel.getByLabel('Perspective').fill('Focus this reply on staffing.')
  await expect(picker).toHaveValue('')
  await button(page, 'Start discussion').click()
  await expect(comment(page, 'Scout')).toContainText('codeo · deepseek-v4-flash')
  await expect(comment(page, 'Reviewer')).toContainText('Reviewer builds on Scout')
  await sidebar(page, 'Tools')
  await button(page, 'Agent directory').click()
  await button(page, 'Edit Scout').click()
  await expect(page.getByRole('textbox', { name: 'Role', exact: true })).toHaveValue(role)
})

test('running discussions sync between devices, can be stopped, and recover from a failed turn', async ({
  page,
  app,
  browser,
}) => {
  // Safari’s tabs and safe area leave 503px on an open Duo.
  await page.setViewportSize({ width: 951, height: 503 })
  await open(page, app)
  const mobile = await browser.newPage({ viewport: { width: 402, height: 874 } })
  try {
    await open(mobile, app)
    await create(page, 'Pause meeting plan')
    await button(mobile, 'Pause meeting plan').click()
    await button(page, 'Discuss post with agents').click()
    await expect(button(page, 'Start discussion')).toBeInViewport({ ratio: 1 })
    await button(page, 'Start discussion').click()
    await expect(mobile.getByText('Planner is replying…')).toBeVisible()
    await expect(button(mobile, 'Delete post')).toBeDisabled()
    await button(mobile, 'Stop discussion').click()
    await expect(page.getByText('Discussion stopped')).toBeVisible()
    await expect(button(page, 'Restart')).toBeEnabled()
    await button(page, 'Back to Board').click()
    await create(page, 'Retry meeting plan')
    await button(page, 'Discuss post with agents').click()
    await button(page, 'Start discussion').click()
    await expect(page.getByText('Discussion failed')).toBeVisible()
    await button(page, 'Restart').click()
    await button(page, 'Start discussion').click()
    await expect(page.getByText('Discussion complete')).toBeVisible()
    await expect(comment(page, 'Planner')).toContainText(
      'Planner suggests starting with a small pilot.',
    )
    await expect(page.getByRole('list', { name: 'Replies to Planner' })).toContainText(
      'Reviewer builds on Planner and recommends a check-in.',
    )
  } finally {
    await mobile.close()
  }
})
