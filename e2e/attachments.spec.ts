import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test as base, expect, type Page, type Request } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { channels, sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page) => page.getByRole('textbox', { name: 'Message Piteser', exact: true })
const txt = (name: string, content = 'Bring a map.') => ({
  name,
  mimeType: 'text/plain',
  buffer: Buffer.from(content),
})
const note = txt('route.txt')
const photo = {
  name: 'portrait.png',
  mimeType: 'image/png',
  buffer: await readFile('apps/web/public/icon-192.png'),
}
const attach = async (page: Page, files: (typeof note)[], privateSend = false, photos = false) => {
  await button(page, privateSend ? 'Attach file' : 'Attach files').click()
  await page
    .getByLabel(photos ? 'Choose photos' : 'Choose files', { exact: true })
    .setInputFiles(files)
  await expect(page.getByLabel('Choose files', { exact: true })).toHaveCount(0)
}
async function connect(page: Page, app: Fixture) {
  const requests: Request[] = []
  page.on('request', (r) => {
    if (r.url().startsWith(app.origin + '/api/')) requests.push(r)
  })
  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  return (path: string, method = 'POST') =>
    requests.filter((r) => new URL(r.url()).pathname === '/api/' + path && r.method() === method)
}
async function download(page: Page, file: typeof note, link = false) {
  const result = page.waitForEvent('download', { timeout: 6000 })
  await page
    .getByRole(link ? 'link' : 'button', { name: 'Download ' + file.name, exact: true })
    .click()
  const data = await result
  expect(data.suggestedFilename()).toBe(file.name)
  expect(await readFile(await data.path())).toEqual(file.buffer)
}

type Exported = { keys: string[]; files: { name: string; type: string; text: string }[] }
async function homeScreen(page: Page) {
  const exports: Exported[] = []
  const downloads: string[] = []
  page.on('download', (item) => downloads.push(item.suggestedFilename()))
  await page.exposeFunction('recordExport', (data: Exported) => exports.push(data))
  await page.addInitScript(() => {
    Object.defineProperties(navigator, {
      standalone: { value: true },
      platform: { value: 'MacIntel' },
      maxTouchPoints: { value: 5 },
      canShare: { value: (data: ShareData) => data.files?.length === 1, configurable: true },
      share: {
        value: async (data: ShareData) => {
          const stub = window as unknown as { recordExport: (data: Exported) => Promise<number> }
          const attempt = await stub.recordExport({
            keys: Object.keys(data),
            files: await Promise.all(
              (data.files ?? []).map(async (file) => ({
                name: file.name,
                type: file.type,
                text: await file.text(),
              })),
            ),
          })
          if (attempt === 1) throw new DOMException('Cancelled', 'AbortError')
        },
      },
    })
  })
  const panel = page.getByRole('dialog', { name: 'Save file' })
  const save = async (file: typeof note) => {
    const count = exports.length
    const before = await page.evaluate(() => performance.timeOrigin)
    await button(page, 'Download ' + file.name).click()
    await expect(panel).toContainText(file.name)
    await expect(panel).toContainText(file.buffer.length + ' bytes')
    await expect(panel).toContainText('Save to Files')
    expect(exports).toHaveLength(count)
    await button(page, 'Save or share…').click()
    await expect(panel).toHaveCount(0)
    expect(exports).toHaveLength(count + 1)
    expect(exports[count]).toEqual({
      keys: ['files'],
      files: [{ name: file.name, type: file.mimeType, text: file.buffer.toString() }],
    })
    expect(downloads).toEqual([])
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before)
  }
  return { exports, panel, save }
}

test('Home Screen export stays in chat when cancelled and saves Board files only on request', async ({
  page,
  app,
}) => {
  const { exports, panel, save } = await homeScreen(page)
  const sent = await connect(page, app)
  const thai = txt('ข้อความ.txt', 'เจอกันตอนเที่ยง\nBring a map.')
  await button(page, 'New chat').click()
  await attach(page, [thai])
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Piteser received ข้อความ.txt')
  const fileId = sent('agent')[0]!.postDataJSON().forwardedProps.attachmentIds[0]
  const reads = () => sent('attachments/' + fileId, 'GET')
  expect(reads()).toHaveLength(0)
  await input(page).fill('Keep this draft')
  await save(thai)
  await expect(input(page)).toHaveValue('Keep this draft')
  expect(reads()).toHaveLength(1)
  await button(page, 'Download ข้อความ.txt').click()
  await panel.getByRole('button', { name: 'Close' }).click()
  expect(reads()).toHaveLength(2)
  expect(exports).toHaveLength(1)
  await button(page, 'Open sidebar').click()
  await sidebar(page, 'Board')
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill('Route plan')
  await attach(page, [note, photo])
  await button(page, 'Publish post').click()
  await save(note)
  await expect(page.getByRole('heading', { name: 'Route plan' })).toBeVisible()
  await button(page, 'Download portrait.png').click()
  await expect(panel).toContainText('Choose Save Image or Save to Files. Tap View More if needed.')
  await panel.getByRole('button', { name: 'Close' }).click()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => false })
  })
  await button(page, 'Download route.txt').click()
  await expect(panel).toContainText('This device can’t share this file')
  await expect(button(page, 'Save or share…')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close' }).click()
  expect(exports).toHaveLength(2)
})

test('Home Screen private exports use only each chosen file and close on Scribe revocation', async ({
  page,
  app,
}) => {
  await app.restart({ channelFiles: '1', scribe: true })
  const { exports, panel, save } = await homeScreen(page)
  const sent = await connect(page, app)
  await page.setViewportSize({ width: 669, height: 951 })
  await sidebar(page, 'Tools')
  await button(page, 'Channel files').click()
  await page.getByRole('button', { name: /Slack owner UOWNER/ }).click()
  await button(page, 'Download slack-notes.txt').click()
  await expect(panel).toBeVisible()
  // Radix portals are siblings. Equal z-indices paint in document order.
  const layers = await panel.evaluate((current) =>
    [...document.querySelectorAll('.overlay, .panel')]
      .sort((a, b) => Number(getComputedStyle(a).zIndex) - Number(getComputedStyle(b).zIndex))
      .map((node) =>
        node === current ? 'save' : node.matches('.overlay') ? 'backdrop' : 'parent',
      ),
  )
  expect(layers).toEqual(['backdrop', 'parent', 'backdrop', 'save'])
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog', { name: 'Slack files' })).toBeVisible()
  await save(txt('slack-notes.txt', 'Synthetic Slack meeting notes.'))
  await button(page, 'All channels').click()
  await page.getByRole('button', { name: /Telegram owner 123/ }).click()
  await save(txt('telegram-checklist.txt', 'Synthetic Telegram checklist.'))
  await button(page, 'Close').click()
  await button(page, 'Telegram · Scribe').click()
  await button(page, 'Review access to Mali').click()
  await button(page, 'Allow and open').click()
  await save(txt('walk.txt', 'Meet by the river at noon.'))
  await button(page, 'Download walk.txt').click()
  await expect(panel).toContainText('walk.txt')
  const revocation = await page.request.post(app.origin + '/api/telegram/access', {
    headers: { origin: app.origin },
    data: { accountId: '701', roomId: '202', approve: false },
  })
  expect(revocation.ok()).toBe(true)
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Room access changed')
  await expect(page.getByText('walk.txt')).toHaveCount(0)
  await button(page, 'Reopen Scribe').click()
  await expect(button(page, 'Review access to Mali')).toBeVisible()
  expect(exports).toHaveLength(3)
  expect(sent('telegram/file')).toHaveLength(2)
  expect(sent('channel-files/decide')).toHaveLength(0)
  expect(sent('telegram/decide')).toHaveLength(0)
  expect(sent('agent')).toHaveLength(0)
  expect(sent('attachments')).toHaveLength(0)
  const stored = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))
  expect(stored).not.toContain('walk.txt')
  expect(stored).not.toContain('Meet by the river at noon.')
})

// Keep the real paired upload and AG-UI endpoint. Reference a missing file
// on the first request, or lose the reply to an actually committed message.
async function firstRun(page: Page, mode: 'reject' | 'delay' | 'disconnect') {
  await page.addInitScript((mode) => {
    const request = window.fetch.bind(window)
    const release = new Promise<void>((resolve) =>
      window.addEventListener('release-rejection', () => resolve(), { once: true }),
    )
    let first = true
    window.fetch = async (path, init) => {
      if (!first || path !== '/api/agent' || typeof init?.body !== 'string')
        return request(path, init)
      first = false
      if (mode === 'disconnect') {
        await (await request(path, init)).text()
        return new Response('')
      }
      const payload = JSON.parse(init.body)
      payload.forwardedProps.attachmentIds = [crypto.randomUUID()]
      const result = await request(path, { ...init, body: JSON.stringify(payload) })
      if (mode === 'delay') await release
      return result
    }
  }, mode)
}

test('a rejected briefing message returns to Piteser and retries on the newly chosen route', async ({
  page,
  app,
}) => {
  await firstRun(page, 'reject')
  const sent = await connect(page, app)
  await button(page, 'Open sidebar').click()
  await button(page, 'Chat with Planner').click()
  const planner = page.getByRole('textbox', { name: 'Message Planner' })
  await planner.fill('A specialist draft')
  await sidebar(page, 'Piteser home')
  await input(page).fill('Keep this question private')
  await button(page, 'Send message').click()
  await expect(page.getByText('File not found or expired. Attach it again.')).toBeVisible()
  await expect(input(page)).toHaveValue('Keep this question private')
  expect(sent('agent')).toHaveLength(1)
  await button(page, 'Choose a model').click()
  await button(page, 'deepseek-v4-flash').click()
  await expect(button(page, 'Choose a model')).toContainText('Codeo · deepseek-v4-flash')
  await button(page, 'Send message').click()
  await expect(button(page, 'Copy reply')).toBeVisible()
  expect(sent('agent')).toHaveLength(2)
  expect(sent('agent')[1]!.postDataJSON().forwardedProps).toMatchObject({
    botId: 'piteser',
    provider: 'codeo',
    model: 'deepseek-v4-flash',
  })
  await button(page, 'Open sidebar').click()
  await button(page, 'Resume draft with Planner').click()
  await expect(planner).toHaveValue('A specialist draft')
})

test('a rejected upload returns to the same bot, route and draft until the owner retries', async ({
  page,
  app,
}) => {
  await firstRun(page, 'reject')
  const sent = await connect(page, app)
  await button(page, 'Open sidebar').click()
  await button(page, 'Chat with Planner').click()
  await button(page, 'Choose a model').click()
  await button(page, 'deepseek-v4-flash').click()
  const text = '  Plan the route  '
  const editor = page.getByRole('textbox', { name: 'Message Planner' })
  await editor.fill(text)
  await attach(page, [note])
  await button(page, 'Send message').click()
  await expect(
    page.getByText('File not found or expired. Attach it again.', { exact: true }),
  ).toBeVisible()
  await expect(editor).toHaveValue(text)
  await expect(button(page, 'Remove route.txt')).toBeVisible()
  await expect(button(page, 'Choose a model')).toContainText('Codeo · deepseek-v4-flash')
  expect(sent('agent')).toHaveLength(1)
  expect(sent('attachments')).toHaveLength(1)
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Planner received route.txt (12 bytes).')
  expect(sent('attachments')).toHaveLength(2)
  expect(sent('agent')).toHaveLength(2)
  expect(sent('agent')[1]!.postDataJSON().forwardedProps).toMatchObject({
    botId: 'planner',
    provider: 'codeo',
    model: 'deepseek-v4-flash',
  })
})

test('a delayed rejection cannot replace a newer file draft or change rooms', async ({
  page,
  app,
}) => {
  await firstRun(page, 'delay')
  const sent = await connect(page, app)
  await button(page, 'New chat').click()
  await input(page).fill('First draft')
  await attach(page, [note])
  await button(page, 'Send message').click()
  await expect.poll(() => sent('agent').length).toBe(1)
  await expect(input(page)).toHaveValue('')
  await input(page).fill('Newer draft')
  await attach(page, [txt('new.txt')])
  await button(page, 'Open sidebar').click()
  await button(page, 'Chat with Planner').click()
  const second = page.getByRole('textbox', { name: 'Message Planner' })
  await second.fill('Other room')
  await page.evaluate(() => window.dispatchEvent(new Event('release-rejection')))
  await expect(
    page.getByText('File not found or expired. Attach it again.', { exact: true }),
  ).toBeVisible()
  await expect(second).toHaveValue('Other room')
  await button(page, 'Open sidebar').click()
  await button(page, 'Resume draft with Piteser').click()
  await expect(input(page)).toHaveValue('Newer draft')
  await expect(button(page, 'Remove new.txt')).toBeVisible()
  await expect(button(page, 'Remove route.txt')).toHaveCount(0)
  expect(sent('attachments')).toHaveLength(1)
  expect(sent('agent')).toHaveLength(1)
})

test('a lost reply never restores or re-uploads a file that may have arrived', async ({
  page,
  app,
}) => {
  await firstRun(page, 'disconnect')
  const sent = await connect(page, app)
  await button(page, 'New chat').click()
  await attach(page, [note])
  await button(page, 'Send message').click()
  await expect(page.getByText(/Reply interrupted/)).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Piteser received route.txt (12 bytes).')
  await expect(button(page, 'Remove route.txt')).toHaveCount(0)
  await expect(button(page, 'Send message')).toBeDisabled()
  await download(page, note, true)
  expect(sent('attachments')).toHaveLength(1)
  expect(sent('agent')).toHaveLength(1)
})

test('files stay with their bot draft and a supported route sends exactly the chosen file', async ({
  page,
  app,
}) => {
  const sent = await connect(page, app)
  await button(page, 'New chat').click()
  await attach(page, [note, photo])
  await expect(button(page, 'Remove route.txt')).toBeVisible()
  await button(page, 'Preview route.txt').click()
  await expect(page.getByRole('dialog', { name: 'File preview' })).toContainText('Bring a map.')
  await button(page, 'Close').click()
  await expect(button(page, 'Send message')).toBeEnabled()
  await button(page, 'Open sidebar').click()
  await expect(button(page, 'Resume draft with Piteser')).toContainText('route.txt')
  await page.getByRole('link', { name: 'Work', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
  await button(page, 'Back to chat').click()
  await expect(button(page, 'Remove route.txt')).toBeVisible()
  await button(page, 'Open sidebar').click()
  await button(page, 'Chat with Planner').click()
  await expect(button(page, 'Remove route.txt')).toHaveCount(0)
  await button(page, 'Open sidebar').click()
  await button(page, 'Resume draft with Piteser').click()
  await button(page, 'Choose a model').click()
  await button(page, 'deepseek-v4-flash').click()
  await expect(button(page, 'Send message')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText('compatible model')
  await button(page, 'Remove portrait.png').click()
  expect(sent('attachments')).toHaveLength(0)
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText('Piteser received route.txt (12 bytes).')
  expect(sent('attachments')).toHaveLength(1)
  expect(sent('agent')[0]!.postDataJSON().forwardedProps).toEqual({
    provider: 'codeo',
    model: 'deepseek-v4-flash',
    botId: 'piteser',
    attachmentIds: [expect.any(String)],
  })
  await download(page, note, true)
  await page.reload()
  await expect(page.getByRole('link', { name: 'Download route.txt' })).toBeVisible()
  await button(page, 'Choose a model').click()
  await button(page, 'claude-opus-5-6').click()
  await button(page, 'Attach files').click()
  await expect(page.getByRole('dialog')).toContainText('This model does not accept files.')
  await expect(page.locator('input[type=file]')).toHaveCount(0)
})

test('invalid photos and partial uploads retain the text and valid files for retry', async ({
  page,
  app,
}) => {
  const sent = await connect(page, app)
  await button(page, 'New chat').click()
  await input(page).fill('Plan our walk')
  await attach(page, [{ ...note, name: 'portrait.HEIC', mimeType: 'image/heic' }], false, true)
  await expect(page.getByRole('alert')).toContainText('JPEG or PNG copy')
  await attach(page, [txt('huge.txt', 'a'.repeat(131073))])
  await expect(page.getByRole('alert')).toContainText('128 KiB')
  await attach(page, [note, { ...photo, buffer: Buffer.from('invalid') }])
  await button(page, 'Send message').click()
  await expect(page.getByRole('alert')).toContainText('Upload failed')
  await expect.poll(() => sent('attachments').length).toBe(2)
  await expect(input(page)).toHaveValue('Plan our walk')
  await expect(button(page, 'Remove route.txt')).toBeVisible()
  expect(sent('agent')).toHaveLength(0)
  await button(page, 'Remove portrait.png').click()
  await attach(page, [photo], false, true)
  await page.setViewportSize({ width: 669, height: 951 })
  await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
  await button(page, 'Send message').click()
  await expect(page.getByRole('article')).toContainText(
    'Piteser received route.txt (12 bytes), portrait.png',
  )
  expect(sent('agent')).toHaveLength(1)
  await button(page, 'Preview portrait.png').click()
  const image = page.getByRole('img', { name: 'portrait.png' })
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(192)
  await button(page, 'Close').click()
  await download(page, photo, true)
})

test('a Board post and attachment-only reply share just the selected comment with agents', async ({
  app,
  page,
}) => {
  await connect(page, app)
  await sidebar(page, 'Board')
  await button(page, 'New post').click()
  await page.getByLabel('Title', { exact: true }).fill('Route plan')
  await attach(page, [note])
  await button(page, 'Publish post').click()
  await expect(page.getByRole('heading', { name: 'Route plan' })).toBeVisible()
  await download(page, note, true)
  await button(page, 'Comment').click()
  await attach(page, [photo], false, true)
  await button(page, 'Post comment').click()
  await button(page, 'Ask agents to reply').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('portrait.png')
  await expect(dialog).not.toContainText('route.txt')
  await dialog.getByRole('button', { name: /^Planner/ }).click()
  await dialog.getByRole('button', { name: /Model ·/ }).click()
  await button(page, 'deepseek-v4-flash').click()
  await expect(button(page, 'Start discussion')).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('compatible')
  await button(page, 'Remove Planner').click()
  await button(page, 'Start discussion').click()
  await expect(page.getByRole('article', { name: 'Comment by Reviewer' })).toContainText(
    'Reviewer received portrait.png',
  )
  await page.reload()
  await download(page, photo, true)
})

test('private Scribe download, edit, caption and reviewed file stay out of the workspace', async ({
  page,
  app,
}) => {
  await app.restart({ scribe: true })
  const sent = await connect(page, app)
  await sidebar(page, 'Tools')
  await button(page, 'Telegram · Scribe').click()
  await button(page, 'Review access to Mali').click()
  await button(page, 'Allow and open').click()
  await download(page, txt('walk.txt', 'Meet by the river at noon.'))
  await button(page, 'Reply to Mali · 28').click()
  const personal = txt('กำหนดการ.txt', 'Private plan for today.')
  await attach(page, [personal], true)
  const caption = '  เจอกันตอนเที่ยง\nBring your map.  '
  await page.getByLabel('Telegram draft').fill(caption)
  await button(page, 'Review').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(personal.name)
  await expect(dialog).toContainText('Ari Demo · 701')
  await expect(dialog).toContainText('Mali · 202')
  await expect(dialog).toContainText('Can we meet by the river at noon?')
  await button(page, 'Preview ' + personal.name).click()
  const preview = page.getByRole('dialog', { name: 'File preview' })
  await expect(preview).toContainText('Private plan for today.')
  await preview.getByRole('button', { name: 'Close', exact: true }).click()
  await dialog.getByText(/Verify file/).click()
  await expect(dialog).toContainText(createHash('sha256').update(personal.buffer).digest('hex'))
  expect(sent('telegram/decide')).toHaveLength(0)
  await button(page, 'Edit').click()
  await expect(page.getByLabel('Telegram draft')).toHaveValue(caption)
  await expect(button(page, 'Remove ' + personal.name)).toBeVisible()
  await button(page, 'Review').click()
  await button(page, 'Send to Telegram').click()
  await expect(dialog).toContainText('Sent. Refresh')
  await button(page, 'Refresh messages').click()
  await download(page, personal)
  await expect(dialog).not.toContainText('Sent. Refresh')
  expect(sent('telegram/decide').map((r) => r.postDataJSON().approve)).toEqual([false, true])
  expect(sent('telegram/file-draft')).toHaveLength(2)
  expect(sent('attachments')).toHaveLength(0)
  expect(sent('agent')).toHaveLength(0)
  const stored = await page.evaluate(async () =>
    JSON.stringify([sessionStorage, localStorage, await (await fetch('/api/state')).json()]),
  )
  expect(stored).not.toContain(personal.name)
  expect(stored).not.toContain('เจอกันตอนเที่ยง')
})

test('a private upload whose review differs from the chosen bytes cannot be approved', async ({
  app,
  page,
}) => {
  await app.restart({ scribe: true })
  await page.addInitScript(() => {
    const request = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const response = await request(...args)
      if (!response.url.endsWith('/api/telegram/file-draft')) return response
      const payload = await response.json()
      payload.file.sha256 = '0'.repeat(64)
      return Response.json(payload)
    }
  })
  const sent = await connect(page, app)
  await sidebar(page, 'Tools')
  await button(page, 'Telegram · Scribe').click()
  await button(page, 'Review access to Mali').click()
  await button(page, 'Allow and open').click()
  await attach(page, [note], true)
  await button(page, 'Review').click()
  await expect(page.getByRole('alert')).toContainText('The file changed.')
  await expect(button(page, 'Send to Telegram')).toHaveCount(0)
  await expect
    .poll(() => sent('telegram/decide').map((request) => request.postDataJSON().approve))
    .toEqual([false])
  expect(sent('attachments')).toHaveLength(0)
})

test('Slack and Telegram bot file transfers require individual recipient and file review', async ({
  page,
  app,
}) => {
  await app.restart({ channelFiles: '1' })
  const sent = await connect(page, app)
  await channels(page)
  for (const [name, file] of [
    ['Slack', 'slack-notes.txt'],
    ['Telegram', 'telegram-checklist.txt'],
  ] as const) {
    await button(page, 'Open ' + name + ' activity ' + name + ' check-in').click()
    await expect(button(page, 'Attach files')).toHaveCount(0)
    await button(page, 'Channel files').click()
    await expect(button(page, 'Download ' + file)).toBeVisible()
    await button(page, 'Close').click()
    await button(page, 'Back to activity').click()
  }
  await button(page, 'Close inbox').click()
  await sidebar(page, 'Tools')
  await button(page, 'Channel files').click()
  for (const [name, recipient, received] of [
    [
      'Slack',
      'Slack owner UOWNER · TTEST',
      txt('slack-notes.txt', 'Synthetic Slack meeting notes.'),
    ],
    [
      'Telegram bot',
      'Telegram owner 123 · bot 777',
      txt('telegram-checklist.txt', 'Synthetic Telegram checklist.'),
    ],
  ] as const) {
    await page.getByRole('button', { name: new RegExp(recipient) }).click()
    await download(page, received)
    await attach(page, [note], true)
    await page.getByLabel('File caption').fill('Check this route')
    await button(page, 'Review file').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('route.txt')
    await expect(dialog).toContainText(recipient)
    await expect(dialog).toContainText('Check this route')
    await button(page, 'Edit').click()
    await expect(page.getByLabel('File caption')).toHaveValue('Check this route')
    await button(page, 'Review file').click()
    await button(page, 'Send to ' + name).click()
    await expect(dialog).toContainText('File sent to ' + name + '.')
    await button(page, 'All channels').click()
  }
  const decisions = sent('channel-files/decide').map((r) => r.postDataJSON())
  expect(decisions.map((entry) => entry.approve)).toEqual([false, true, false, true])
  expect(new Set(decisions.map((entry) => entry.id)).size).toBe(2)
  expect(new Set(decisions.map((entry) => entry.revision)).size).toBe(4)
  expect(sent('attachments')).toHaveLength(0)
  expect(sent('agent')).toHaveLength(0)
})

test('limited Slack scopes are visible and uncertain bot file delivery cannot be sent twice', async ({
  page,
  app,
}) => {
  await app.restart({ channelFiles: 'limited' })
  const sent = await connect(page, app)
  await sidebar(page, 'Tools')
  await button(page, 'Channel files').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('files:read and files:write')
  await page.getByRole('button', { name: /Slack owner/ }).click()
  await expect(button(page, 'Attach file')).toHaveCount(0)
  await expect(button(page, 'Download slack-notes.txt')).toHaveCount(0)
  await button(page, 'All channels').click()
  await page.getByRole('button', { name: /Telegram owner/ }).click()
  await attach(page, [note], true)
  await page.getByLabel('File caption').fill('Uncertain delivery')
  await button(page, 'Review file').click()
  await button(page, 'Send to Telegram bot').click()
  await expect(dialog).toContainText('Delivery is uncertain.')
  await expect(button(page, 'Send to Telegram bot')).toHaveCount(0)
  await expect(button(page, 'Review file')).toHaveCount(0)
  expect(sent('channel-files/decide')).toHaveLength(1)
})
