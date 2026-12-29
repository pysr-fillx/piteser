import { test as base, expect, type Page } from '@playwright/test'
import type { Command, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture; pastChats: false | 'sample' | 'many' }>({
  app: serve,
  pastChats: false,
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function send(page: Page, message: string) {
  await page.getByRole('textbox', { name: 'Message Piteser' }).fill(message)
  await button(page, 'Send message').click()
}

async function openMemory(page: Page) {
  await button(page, 'Quick actions').click()
  await page.getByRole('menuitem', { name: 'Memory' }).click()
}

async function command(page: Page, app: Fixture, command: Command) {
  const response = await page.request.post(app.origin + '/api/commands', {
    headers: { Origin: app.origin },
    data: { requestId: crypto.randomUUID(), command },
  })
  expect(response.ok()).toBe(true)
}

test.beforeEach(async ({ page, app, pastChats }) => {
  if (pastChats) await app.restart({ pastChats })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await button(page, 'New chat').click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
})

test('private chat learns a fact, respects a pause and lets the owner edit or forget it', async ({
  page,
}) => {
  const receipt = button(page, 'Saved to memory')
  const learning = page.getByRole('switch', { name: 'Automatic memory' })
  const panel = page.getByRole('dialog', { name: 'Memory' })
  const search = panel.getByRole('searchbox', { name: 'Search memories' })
  await send(page, 'Harbor is our app.')
  await receipt.click()
  await expect(button(page, 'Forget Harbor is our app.')).toBeVisible()
  await openMemory(page)
  await expect(learning).toBeChecked()
  expect((await learning.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(panel.getByText('Learned from private chat')).toBeVisible()
  await button(page, 'Edit Harbor is our app.').click()
  await panel.getByRole('textbox', { name: 'Edit memory' }).fill('Harbor is our mobile app.')
  await button(page, 'Save changes').click()
  await expect(panel.getByText('Saved by you')).toBeVisible()
  await learning.click()
  await expect(learning).not.toBeChecked()
  await button(page, 'Close').click()
  await expect(receipt).toHaveCount(0)

  await page.reload()
  await send(page, 'Beacon is our app.')
  await expect(button(page, 'Copy reply')).toHaveCount(2)
  await expect(receipt).toHaveCount(0)
  await page.setViewportSize({ width: 669, height: 951 })
  await openMemory(page)
  await expect(learning).not.toBeChecked()
  await search.fill('Beacon')
  await expect(panel.getByText('No matching memories.')).toBeVisible()
  await search.fill('HARBOR')
  await expect(panel.getByText('Harbor is our mobile app.')).toBeVisible()
  await learning.click()
  await expect(learning).toBeChecked()
  await button(page, 'Close').click()

  await send(page, 'Cove is our app.')
  await receipt.click()
  await button(page, 'Forget Cove is our app.').click()
  await expect(receipt).toHaveCount(0)
  await openMemory(page)
  await expect(panel.getByText('Harbor is our mobile app.')).toBeVisible()
  await expect(panel.getByText('Cove is our app.')).toHaveCount(0)
})

test('search finds older memories and a concurrent correction invalidates a pending forget', async ({
  page,
  app,
}) => {
  const original = 'Harbor ships on Mondays.'
  const revised = 'Harbor ships on Tuesdays.'
  await command(page, app, { type: 'memory.save', text: original })
  const state: Workspace = await (await page.request.get(app.origin + '/api/state')).json()
  const id = state.memories[0]!.id
  for (let i = 1; i <= 45; i++) {
    await command(page, app, { type: 'memory.save', text: 'Delivery note ' + i })
  }

  await openMemory(page)
  await expect(button(page, 'Show more memories')).toBeVisible()
  await expect(button(page, 'Remove ' + original)).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Search memories' }).fill('harbor')
  await button(page, 'Remove ' + original).click()
  await expect(button(page, 'Forget')).toBeEnabled()
  await command(page, app, { type: 'memory.update', id, expected: original, text: revised })
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('This memory changed.')
  await expect(button(page, 'Forget')).toBeDisabled()
  await button(page, 'Cancel').click()
  await expect(button(page, 'Edit ' + revised)).toBeVisible()
})

test('a new chat receives the matching learned note after many unrelated saves', async ({
  page,
  app,
}) => {
  const note =
    'Harbor is our app. An event means a notice for users. Delta is an exchange in Harbor.'
  await send(page, note)
  await expect(button(page, 'Saved to memory')).toBeVisible()
  for (let i = 0; i < 32; i++)
    await command(page, app, { type: 'memory.save', text: 'Shopping list ' + i })
  await button(page, 'Start a new chat').click()
  await send(page, 'What do you remember about Harbor and Delta?')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article .prose').getByText(note, { exact: true })).toBeVisible()
  await expect(page.locator('article')).not.toContainText('Shopping list')
})

test.describe('Review past chats', () => {
  test.use({ pastChats: 'sample' })

  test('preview is private until the owner saves a selection, then fresh chats recall it', async ({
    app,
    page,
  }) => {
    const state = async (): Promise<Workspace> =>
      (await page.request.get(app.origin + '/api/state')).json()
    const before = await state()
    expect(before.memories).toEqual([])
    const review = button(page, 'Review past chats')
    const dialog = page.getByRole('dialog', { name: 'Review past chats' })
    const preference = dialog.getByRole('checkbox', {
      name: 'I prefer concise replies.',
      exact: true,
    })
    const requests: string[] = []
    page.on('request', (request) => {
      if (request.url() === app.origin + '/api/memory/history') requests.push(request.method())
    })
    await openMemory(page)
    await expect(review).toBeEnabled()
    expect(requests).toEqual([])
    const preview = page.waitForResponse(app.origin + '/api/memory/history')
    await review.click()
    await expect(dialog.getByRole('checkbox')).toHaveCount(3)
    await expect(dialog).toContainText('Checked 4 messages')
    const response = await preview
    expect(response.headers()['cache-control']).toContain('no-store')
    expect(await response.text()).not.toMatch(/Summit|shipping/)
    expect(requests).toEqual(['GET'])
    await button(page, 'Cancel').click()
    await expect(dialog).toHaveCount(0)
    expect((await state()).revision).toBe(before.revision)
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      'Harbor',
    )

    await review.click()
    await expect(preference).toBeChecked()
    await button(page, 'Clear all').click()
    await expect(preference).not.toBeChecked()
    await expect(dialog.getByRole('button', { name: /^Save/ })).toBeDisabled()
    await button(page, 'Select all').click()
    await preference.uncheck()
    await expect(dialog).toContainText('unchecked suggestions')
    const save = button(page, 'Save 2 memories')
    for (const [width, height] of [
      [466, 678],
      [669, 951],
      [951, 669],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect(preference).not.toBeChecked()
      await expect(save).toBeInViewport()
      await expect
        .poll(() => dialog.evaluate((element) => element.scrollWidth))
        .toBeLessThanOrEqual(width)
    }
    const saving = page.waitForRequest(app.origin + '/api/commands')
    await save.click()
    const sent = await saving
    expect(sent.postDataJSON().command.type).toBe('memory.import')
    expect(sent.postDataJSON().command.ids).toHaveLength(2)
    expect(sent.postData()).not.toMatch(/Harbor|Launch|concise/)
    await expect(page.getByText('Saved 2 memories.')).toBeVisible()
    const saved = (await state()).memories
    expect(saved.map((item) => item.text).sort()).toEqual([
      'Harbor is our app.',
      'Launch means a release notice.',
    ])
    expect(saved.every((item) => item.learned?.source === 'web')).toBe(true)
    await page.goto('about:blank')
    await app.restart({})
    await page.goto(app.origin)
    await openMemory(page)
    await review.click()
    // Deselecting the preference intentionally leaves it out of future batches too.
    await expect(dialog).toContainText('No new memories found.')
    await button(page, 'Cancel').click()
    await button(page, 'Close').click()
    await button(page, 'Open chat product').click()
    await button(page, 'Saved to memory').click()
    await expect(button(page, 'Forget Harbor is our app.')).toBeVisible()
    await button(page, 'Start a new chat').click()
    await send(page, 'What do you remember about Harbor?')
    await expect(page.locator('article')).toHaveCount(1)
    await expect(page.locator('article .prose')).toHaveText('Harbor is our app.')
  })

  test('pause blocks review and a stale selection cannot recover deleted or forgotten facts', async ({
    page,
    app,
  }) => {
    const review = button(page, 'Review past chats')
    const dialog = page.getByRole('dialog', { name: 'Review past chats' })
    const learning = page.getByRole('switch', { name: 'Automatic memory' })
    await openMemory(page)
    await learning.click()
    await expect(learning).not.toBeChecked()
    await expect(review).toBeDisabled()
    await learning.click()
    await review.click()
    await expect(button(page, 'Save 3 memories')).toBeEnabled()
    await command(page, app, { type: 'thread.delete', id: 'product' })
    await button(page, 'Review again').click()
    await expect(dialog.getByRole('checkbox')).toHaveCount(2)
    await expect(dialog).not.toContainText('Harbor')
    await button(page, 'Save 2 memories').click()
    await button(page, 'Remove I prefer concise replies.').click()
    await button(page, 'Forget').click()
    await expect(button(page, 'Remove I prefer concise replies.')).toHaveCount(0)
    await button(page, 'Edit Launch means a release notice.').click()
    await page
      .getByRole('textbox', { name: 'Edit memory' })
      .fill('A release is announced on Friday.')
    await button(page, 'Save changes').click()
    await expect(page.getByText('Saved by you')).toBeVisible()
    await review.click()
    await expect(dialog).toContainText('No new memories found.')
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await button(page, 'Cancel').click()
    await expect(page.getByText('A release is announced on Friday.')).toBeVisible()
  })
})

test.describe('Review past chats in batches', () => {
  test.use({ pastChats: 'many' })

  test('the owner can skip all 100 suggestions and save only the next one', async ({
    app,
    page,
  }) => {
    await openMemory(page)
    await button(page, 'Review past chats').click()
    const dialog = page.getByRole('dialog', { name: 'Review past chats' })
    await expect(dialog.getByRole('checkbox')).toHaveCount(100)
    await expect(button(page, 'Save 100 memories')).toBeInViewport()
    await button(page, 'Clear all').click()
    await button(page, 'Skip this batch').click()
    await expect(dialog.getByRole('checkbox')).toHaveCount(1)
    const last = 'Harbor 97 is our app.'
    await expect(dialog.getByRole('checkbox', { name: last })).toBeChecked()
    await button(page, 'Save 1 memory').click()
    await expect(page.getByText('Saved 1 memory.')).toBeVisible()
    const state: Workspace = await (await page.request.get(app.origin + '/api/state')).json()
    expect(state.memories.map((memory) => memory.text)).toEqual([last])
    await button(page, 'Review past chats').click()
    await expect(dialog).toContainText('No new memories found.')
  })
})

test('the owner can compare a saved preference with a new statement before replacing it', async ({
  page,
  app,
}) => {
  await command(page, app, { type: 'memory.save', text: 'I prefer concise replies.' })
  await send(page, 'I prefer detailed replies.')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await openMemory(page)
  const panel = page.getByRole('dialog', { name: 'Memory' })
  const review = panel.getByRole('region', { name: 'Review memory changes' })
  await review.getByRole('button', { name: 'I prefer concise replies.' }).click()
  await expect(review.getByText('I prefer detailed replies.')).toBeVisible()
  await review.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(button(page, 'Edit I prefer detailed replies.')).toBeVisible()
  await expect(panel.getByText('Saved by you')).toBeVisible()
})
