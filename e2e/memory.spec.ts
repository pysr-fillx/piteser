import { test as base, expect, type Page } from '@playwright/test'
import type { Command, Workspace } from '@piteser/core'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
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

test.beforeEach(async ({ page, app }) => {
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
