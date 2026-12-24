import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test as base, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser' })
const meta = (page: Page) => page.locator('meta[name="piteser-version"]')
const nextTitle = 'Piteser · Updated'

async function open(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  if (await page.evaluate(() => matchMedia('(max-width: 759px)').matches))
    await button(page, 'New chat').click()
  await expect(composer(page)).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
    .toBe('activated')
  await expect(meta(page)).toHaveAttribute('content', /^[a-f0-9]{12}$/)
  return (await meta(page).getAttribute('content'))!
}

async function publish(build: string, current: string) {
  const index = join(build, 'index.html')
  const worker = join(build, 'sw.js')
  const html = await readFile(index, 'utf8')
  const script = await readFile(worker, 'utf8')
  const next = current === '0123456789ab' ? 'abcdef012345' : '0123456789ab'
  expect(script).toContain('piteser-' + current)
  // Publish the new shell before the worker can start its install.
  await writeFile(
    index,
    html
      .replace('content="' + current + '"', 'content="' + next + '"')
      .replace('<title>Piteser</title>', '<title>' + nextTitle + '</title>'),
  )
  await writeFile(worker, script.replace('piteser-' + current, 'piteser-' + next))
  return next
}

async function checkForUpdate(page: Page, build: string, current: string, other?: Page) {
  const before = await page.evaluate(() => performance.timeOrigin)
  await button(page, 'Settings').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Build ' + current)).toBeVisible()
  const check = button(page, 'Check for updates')
  const apply = dialog.getByRole('button', { name: 'Update now' })
  await expect(check).toBeEnabled()
  if (other) {
    // Hold the original press while the second tab discovers an update.
    // Releasing it must never activate a newly displayed Update now button.
    await check.hover()
    await page.mouse.down()
  }
  const next = await publish(build, current)
  if (other) {
    await other.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      await registration.update()
    })
    await expect(apply).toBeVisible()
    await apply.hover()
    await page.mouse.up()
  } else await check.click()
  await expect(apply).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state),
    )
    .toBe('installed')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(button(page, 'Later')).toBeVisible()
  await expect(button(page, 'Update now')).toBeVisible()
  await expect(meta(page)).toHaveAttribute('content', current)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before)
  return next
}

async function expectShell(page: Page, version: string, retained?: string) {
  await expect(page).toHaveTitle(nextTitle)
  await expect(meta(page)).toHaveAttribute('content', version)
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
    .toBe('activated')
  await expect
    .poll(() => page.evaluate(async () => (await caches.keys()).sort()))
    .toEqual([...(retained ? ['piteser-' + retained] : []), 'piteser-' + version].sort())
  for (const id of retained ? [version, retained] : [version]) {
    const shell = await page.evaluate(
      async (key) => (await caches.match('/', { cacheName: key }))?.text(),
      'piteser-' + id,
    )
    expect(shell).toContain('content="' + id + '"')
  }
  const session = await page.request.get(new URL('/api/session', page.url()).href)
  expect(await session.json()).toEqual({ paired: true })
  await expect(composer(page)).toBeVisible()
  await expect(button(page, 'Update now')).toBeHidden()
}

test('updating waits for unsent files without persisting their bytes or names', async ({
  app,
  page,
}) => {
  const current = await open(page, app)
  await composer(page).fill('Save this text')
  await button(page, 'Attach files').click()
  await page.getByLabel('Choose files').setInputFiles({
    name: 'private-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('No automatic upload'),
  })
  const next = await checkForUpdate(page, app.build, current)
  await button(page, 'Update now').click()
  await expect(page.getByText(/Send or remove selected files/)).toBeVisible()
  await expect(meta(page)).toHaveAttribute('content', current)
  await expect(composer(page)).toHaveValue('Save this text')
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  expect(stored).not.toContain('private-notes.txt')
  expect(stored).not.toContain('No automatic upload')
  await button(page, 'Remove private-notes.txt').click()
  await button(page, 'Update now').click()
  await expectShell(page, next)
  await expect(composer(page)).toHaveValue('Save this text')
})

test('deferring an update leaves the chat live and applying it restores the latest draft', async ({
  app,
  page,
}) => {
  const current = await open(page, app)
  const prompt = 'What should I do next?'
  const draft = 'Follow up on the release\nTomorrow at noon'
  await composer(page).fill(prompt)
  await button(page, 'Send message').click()
  await expect(button(page, 'Copy reply')).toBeVisible()
  await composer(page).fill(draft)
  const before = await page.evaluate(() => performance.timeOrigin)
  const next = await checkForUpdate(page, app.build, current)
  await button(page, 'Later').click()
  await expect(button(page, 'Update now')).toBeHidden()
  await expect(composer(page)).toHaveValue(draft)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before)
  const latest = draft + ' — Bangkok time'
  await composer(page).fill(latest)
  await button(page, 'Settings').click()
  await button(page, 'Update now').click()
  await expectShell(page, next)
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(before)
  await expect(page.getByRole('article').getByText(prompt, { exact: true })).toBeVisible()
  await expect(composer(page)).toHaveValue(latest)
  expect(await page.evaluate(() => sessionStorage.getItem('piteser:update-drafts'))).toBeNull()
})

test('a missing update asset leaves the current shell and draft usable', async ({ app, page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const current = await open(page, app)
  const draft = 'Keep this draft'
  await composer(page).fill(draft)
  await button(page, 'Back to Rooms').click()
  await button(page, 'Settings').click()
  await rm(join(app.build, 'icon-192.png'))
  await publish(app.build, current)
  await button(page, 'Check for updates').click()
  await expect(page.getByText('Couldn’t check for updates.', { exact: false })).toBeVisible()
  await expect(button(page, 'Update now')).toBeHidden()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'Resume draft with Piteser').click()
  await expect(composer(page)).toHaveValue(draft)
  await expect(button(page, 'Send message')).toBeEnabled()
  // The server now serves v2. The controlling worker must still supply v1.
  const shell = await page.evaluate(async () => (await fetch('/')).text())
  expect(shell).toContain('content="' + current + '"')
  // An empty cache left by a failed install could displace the working shell
  // when a later release retains one previous version for another open tab.
  expect(await page.evaluate(() => caches.keys())).toEqual(['piteser-' + current])
})

test('applying the banner update keeps an older tab and its cached shell available', async ({
  app,
  page,
}) => {
  const current = await open(page, app)
  const other = await page.context().newPage()
  try {
    await other.goto(app.origin)
    const draft = 'Draft in a second tab'
    await composer(other).fill(draft)
    const before = await other.evaluate(() => performance.timeOrigin)
    const next = await checkForUpdate(page, app.build, current, other)
    await button(page, 'Update now').click()
    await expectShell(page, next, current)
    await expect(button(other, 'Update now')).toBeVisible()
    expect(await other.evaluate(() => performance.timeOrigin)).toBe(before)
    await expect(meta(other)).toHaveAttribute('content', current)
    await expect(composer(other)).toHaveValue(draft)
    await button(other, 'Update now').click()
    await expectShell(other, next, current)
    await expect(composer(other)).toHaveValue(draft)
  } finally {
    await other.close()
  }
})
