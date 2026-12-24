import { createECDH, randomBytes } from 'node:crypto'
import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function pair(page: Page, app: Fixture) {
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await expect(page.getByRole('heading', { name: 'Stay in the loop' })).toBeVisible()
}
async function open(page: Page, app: Fixture) {
  await pair(page, app)
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  if (await page.evaluate(() => matchMedia('(max-width: 759px)').matches))
    await button(page, 'New chat').click()
  await expect(page.getByRole('heading', { name: 'How can I help?' })).toBeVisible()
}
async function send(page: Page, prompt: string) {
  await page.getByRole('textbox', { name: 'Message Piteser' }).fill(prompt)
  await button(page, 'Send message').click()
}
async function closePanel(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
}

test('pairing, install guidance, model selection and approval across Duo display changes', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 466, height: 678 })
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }),
  )
  await page.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 }))
  await page.goto(app.origin)
  await button(page, 'Add to Home Screen').click()
  await expect(page.getByText('In Safari, tap', { exact: false })).toBeVisible()
  await button(page, 'Got it').click()
  await page.getByLabel('One-time code').fill('0000-0000-XXXX')
  await button(page, 'Connect device').click()
  await expect(page.getByRole('alert')).toContainText('invalid or expired')
  await pair(page, app)
  await button(page, 'How to install').click()
  await button(page, 'Got it').click()
  await button(page, 'Not now').click()
  await button(page, 'New chat').click()
  await button(page, 'Choose a model').click()
  await page.getByPlaceholder('Find a model or provider').fill('deepseek')
  await button(page, 'deepseek-v4-flash').click()
  await send(page, 'Add a task: Proofread release notes')
  await expect(button(page, 'Allow once')).toBeVisible()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(page.getByText('Codeo · deepseek-v4-flash').first()).toBeVisible()
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  await expect(page.getByText('Your task list is empty.')).toBeVisible()
  await closePanel(page)
  await button(page, 'Rooms').click()
  await button(page, 'Allow once').click()
  await expect(page.getByText('completed', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 466, height: 678 })
  await button(page, 'Back to Rooms').click()
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  await button(page, 'Complete Proofread release notes').click()
  await expect(button(page, 'Reopen Proofread release notes')).toBeVisible()
  await closePanel(page)
  await button(page, 'Rooms').click()
  await button(page, 'Open room Add a task: Proofread release notes').click()
  await page.reload()
  await expect(page.getByText('completed', { exact: true })).toBeVisible()
  await expect(button(page, 'Choose a model')).toContainText('deepseek-v4-flash')
})

test('search, memory, themes, revocation and private data excluded from Cache Storage', async ({
  app,
  page,
}) => {
  await open(page, app)
  await button(page, 'Tools').click()
  const nav = page.getByRole('navigation', { name: 'Workspace tools' })
  await nav.getByText('Memory').click()
  await page.getByPlaceholder('What should I remember?').fill('I prefer UTC.')
  await button(page, 'Save').click()
  await button(page, 'Remove I prefer UTC.').click()
  await button(page, 'Forget').click()
  await expect(page.getByText('No saved memories yet.')).toBeVisible()
  await closePanel(page)
  await nav.getByText('Search apps').click()
  await expect(page.getByRole('button', { name: /Notion/ })).toBeDisabled()
  await page.getByPlaceholder('Search GitHub').fill('is:open')
  await button(page, 'Review search').click()
  await button(page, 'Allow once').click()
  await expect(page.getByRole('link', { name: 'Prepare the next release' })).toHaveAttribute(
    'href',
    'https://github.com/pysr-fillx/piteser',
  )
  await closePanel(page)
  await button(page, 'Settings').click()
  await button(page, 'Dark').click()
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await button(page, 'Settings').click()
  await button(page, 'Disconnect this device').click()
  await button(page, 'Disconnect').click()
  await expect(page.getByLabel('One-time code')).toBeVisible()
  const response = await page.request.get(app.origin + '/api/state')
  expect(response.status()).toBe(401)
  const cached = await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    const urls = await Promise.all(
      (await caches.keys()).map(async (key) =>
        (await (await caches.open(key)).keys()).map((item) => new URL(item.url).pathname),
      ),
    )
    return urls.flat()
  })
  expect(cached).toContain('/')
  expect(cached.some((path) => path.startsWith('/api'))).toBe(false)
})

test('two paired clients see shared updates, cancel a run, and delete its conversation', async ({
  app,
  page,
  browser,
}) => {
  await open(page, app)
  const mobile = await browser.newPage({ viewport: { width: 402, height: 874 } })
  try {
    await open(mobile, app)
    await send(page, 'Add a task: Finish the mobile check')
    await button(mobile, 'Review approvals, 1 pending').click()
    await button(mobile, 'Deny').click()
    await expect(page.getByText('denied', { exact: true })).toBeVisible()
    await closePanel(mobile)
    await send(page, 'Wait for stop')
    await expect(button(page, 'Stop reply')).toBeVisible()
    await button(page, 'Stop reply').click()
    await expect(page.getByText('Run stopped.').first()).toBeVisible()
    await page.reload()
    await expect(page.getByRole('article').getByText('Run stopped.')).toBeVisible()
    await page.getByRole('button', { name: /Chat options for/ }).click()
    await page.getByRole('menuitem', { name: 'Delete chat' }).click()
    await button(page, 'Delete chat').click()
    await expect(page.getByRole('heading', { name: 'How can I help?' })).toBeVisible()
    await expect(page.getByText('Your conversations will appear here.')).toBeVisible()
  } finally {
    await mobile.close()
  }
})

test('streaming, reconnect, and keyboard targets at small iPhone widths', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await open(page, app)
  await button(page, 'Tasks').click()
  await page.getByPlaceholder('Add a task').fill('Write the update')
  await button(page, 'Add').click()
  await closePanel(page)
  await send(page, 'What is on my list?')
  await expect(
    page.getByRole('listitem', { name: '' }).filter({ hasText: 'Write the update' }),
  ).toBeVisible()
  await expect(button(page, 'Copy reply')).toBeVisible()
  for (const [width, height] of [
    [320, 568],
    [402, 874],
    [466, 678],
    [951, 669],
    [669, 951],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(page.getByRole('textbox', { name: 'Message Piteser' })).toBeInViewport()
    await expect(button(page, 'Send message')).toBeInViewport()
    await expect
      .poll(() => page.evaluate(() => document.body.scrollWidth))
      .toBeLessThanOrEqual(width)
  }
  await page.reload()
  await expect(page.getByText('Write the update', { exact: true })).toBeVisible()
})

test('push permission is explicit and granted opt-in can be reversed', async ({ app, page }) => {
  const subscription = {
    endpoint: 'https://web.push.apple.com/test_fixture',
    expirationTime: null,
    keys: {
      auth: randomBytes(16).toString('base64url'),
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
    },
  }
  await page.addInitScript((data) => {
    let permission = 'default'
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(window, 'Notification', {
      value: {
        get permission() {
          return permission
        },
        requestPermission() {
          document.documentElement.dataset.permission = 'requested'
          permission = 'granted'
          return Promise.resolve(permission)
        },
      },
    })
    if (!('PushManager' in window))
      Object.defineProperty(window, 'PushManager', { value: class {} })
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
      value: {
        getSubscription: () => Promise.resolve(null),
        subscribe: () => Promise.resolve(data),
      },
    })
  }, subscription)
  await pair(page, app)
  await expect(page.locator('html')).not.toHaveAttribute('data-permission', 'requested')
  await button(page, 'Enable notifications').click()
  await expect(page.locator('html')).toHaveAttribute('data-permission', 'requested')
  await button(page, 'Settings').click()
  await button(page, 'Turn off').click()
  await expect(button(page, 'Enable notifications')).toBeVisible()
  const response = await page.request.get(app.origin + '/api/notifications')
  expect(await response.json()).toMatchObject({ subscribed: false })
})

test('the Duo cover keeps the input and send control on one row with the keyboard open', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 466, height: 678 })
  await open(page, app)
  const input = page.getByRole('textbox', { name: 'Message Piteser' })
  await input.focus()
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--right', '84px')
    // Safari can shrink both heights together on the Duo cover.
    Object.defineProperty(window, 'innerHeight', { value: 174, configurable: true })
    Object.defineProperty(window.visualViewport, 'height', { value: 174, configurable: true })
    window.visualViewport?.dispatchEvent(new Event('resize'))
  })
  await expect(button(page, 'Choose a model')).toBeHidden()
  await expect(button(page, 'Back to Rooms')).toBeHidden()
  await input.fill('Show my tasks')
  const send = button(page, 'Send message')
  const entry = await input.boundingBox()
  const action = await send.boundingBox()
  expect(entry).toBeTruthy()
  expect(action).toBeTruthy()
  expect(entry!.width).toBeGreaterThan(195)
  expect(entry!.x + entry!.width).toBeLessThanOrEqual(action!.x)
  expect(action!.y + action!.height).toBeLessThanOrEqual(174)
  expect(action!.x + action!.width).toBeLessThanOrEqual(466 - 84)
  await input.blur()
  expect(await send.boundingBox()).toEqual(action)
  await input.focus()
  await send.click()
  await page.evaluate(() => {
    Reflect.deleteProperty(window, 'innerHeight')
    Reflect.deleteProperty(window.visualViewport!, 'height')
    window.visualViewport?.dispatchEvent(new Event('resize'))
  })
  await expect(button(page, 'Copy reply')).toBeVisible()
})

test('rooms open first on phones, with searchable previews, synced pins and per-room drafts', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await pair(page, app)
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('heading', { name: 'Rooms' })).toBeVisible()
  await expect(button(page, 'Rooms')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Board')).toBeInViewport()
  await expect(button(page, 'Tools')).toBeInViewport()
  await button(page, 'New chat').click()
  await send(page, 'Weekend plans')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await button(page, 'Back to Rooms').click()
  await expect(button(page, 'Open room Weekend plans')).toContainText('You have a clear schedule.')
  await button(page, 'Chat options for Weekend plans').click()
  await page.getByRole('menuitem', { name: 'Rename room' }).click()
  const name = page.getByLabel('Room name')
  await expect(name).toHaveValue('Weekend plans')
  await name.fill('  ')
  await expect(button(page, 'Save')).toBeDisabled()
  await name.fill('  Thursday  ')
  await button(page, 'Save').click()
  await button(page, 'Chat options for Thursday').click()
  await page.getByRole('menuitem', { name: 'Pin room' }).click()
  const pinned = page.getByRole('region', { name: 'Pinned' })
  await expect(pinned).toContainText('Thursday')
  await button(page, 'New chat').click()
  await send(page, 'Budget review')
  await expect(button(page, 'Copy reply')).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message Piteser' })
  await composer.fill('Put this on Friday')
  await button(page, 'Back to Rooms').click()
  const search = page.getByRole('searchbox', { name: 'Search rooms' })
  await search.fill('thurs')
  await expect(button(page, 'Open room Thursday')).toBeVisible()
  await expect(button(page, 'Open room Budget review')).toBeHidden()
  await search.fill('clear schedule')
  await expect(button(page, 'Open room Thursday')).toBeVisible()
  await search.fill('friday')
  await expect(button(page, 'Open room Budget review')).toContainText('Draft · Put this on Friday')
  await search.fill('nothing to see')
  await expect(page.getByText('No rooms found.')).toBeVisible()
  await search.clear()
  await button(page, 'Open room Thursday').click()
  await expect(composer).toHaveValue('')
  await composer.fill('Keep this draft on Thursday')
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(pinned).toContainText('Thursday')
  await expect(composer).toHaveValue('Keep this draft on Thursday')
  await button(page, 'Board').click()
  await expect(button(page, 'New post')).toBeVisible()
  await button(page, 'Rooms').click()
  await expect(composer).toHaveValue('Keep this draft on Thursday')
  await button(page, 'Open room Budget review').click()
  await page.setViewportSize({ width: 466, height: 678 })
  await expect(composer).toHaveValue('Put this on Friday')
  await button(page, 'Back to Rooms').click()
  await page.reload()
  await expect(pinned).toContainText('Thursday')
  await expect(page.getByText('Draft ·')).toHaveCount(0)
  await button(page, 'Chat options for Thursday').click()
  await page.getByRole('menuitem', { name: 'Unpin room' }).click()
  await expect(pinned).toBeHidden()
  await expect(page.getByRole('region', { name: 'Recent' })).toContainText('Thursday')
})

test('the picker distinguishes routes, persists favorites and accepts keyboard selection', async ({
  app,
  page,
}) => {
  await open(page, app)
  await button(page, 'Choose a model').click()
  const viaCod = button(page, 'gpt-6.3-astra via cod')
  const viaCodeo = button(page, 'gpt-6.3-astra via codeo')
  await expect(viaCod).toHaveAttribute('aria-pressed', 'true')
  await expect(viaCodeo).toContainText('eopay.xyz')
  await button(page, 'Remove gpt-6.3-astra via codeo from favorites').click()
  await button(page, 'Add deepseek-v4-flash via codeo to favorites').click()
  await page.reload()
  await button(page, 'Choose a model').click()
  await button(page, 'Favorites').click()
  await expect(viaCod).toBeVisible()
  await expect(viaCodeo).toBeHidden()
  await expect(button(page, 'deepseek-v4-flash')).toBeVisible()
  await button(page, 'Anthropic').click()
  await expect(button(page, 'claude-opus-5-6')).toContainText('Claude Code · claude')
  const search = page.getByPlaceholder('Find a model or provider')
  await search.fill('unknown-model-xyz')
  await expect(page.getByText('No matching models.')).toBeVisible()
  await search.fill('cod gpt')
  await expect(viaCodeo).toBeHidden()
  await search.fill('codeo gpt')
  await expect(viaCod).toBeHidden()
  await search.press('ArrowDown')
  await expect(viaCodeo).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(search).toBeFocused()
  await search.press('Enter')
  await expect(button(page, 'Choose a model')).toContainText('Codeo · gpt-6.3-astra')
  await page.reload()
  await expect(button(page, 'Choose a model')).toContainText('Codeo · gpt-6.3-astra')
})

test('a reconnect refreshes channel availability without a workspace revision change', async ({
  app,
  page,
}) => {
  const connected = page.waitForResponse(
    (response) => response.url() === app.origin + '/api/events' && response.ok(),
  )
  await open(page, app)
  await button(page, 'Settings').click()
  const panel = page.getByRole('dialog')
  await expect(panel.getByText('Web only')).toBeVisible()
  const channel = (name: string) => panel.getByText(name, { exact: true }).locator('..')
  await expect(channel('Slack')).toContainText('Off in this process')
  await expect(channel('Telegram')).toContainText('Off in this process')
  await expect(panel).toContainText(
    'A room’s model receives recent messages, saved memories and open tasks.',
  )
  await expect(panel).toContainText(
    'Agents invited to the Board receive the post and relevant comments.',
  )
  await connected
  // Restart on the same port with the same SQLite workspace and session.
  const revision = async () =>
    (await (await page.request.get(app.origin + '/api/state')).json()).revision
  const initial = await revision()
  await app.restart({ slack: true })
  expect(await revision()).toBe(initial)
  await expect(panel.getByText('Web and messaging')).toBeVisible({ timeout: 12000 })
  await expect(channel('Slack')).toContainText('Enabled · Bot messages')
  await expect(panel).toContainText('It can’t search your Slack workspace.')
  await expect(channel('Telegram')).toContainText('Off in this process')
})

test('rooms remember their exact route and block sending if that route becomes unavailable', async ({
  app,
  page,
}) => {
  await open(page, app)
  const picker = button(page, 'Choose a model')
  const composer = page.getByRole('textbox', { name: 'Message Piteser' })
  await send(page, 'First room')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await button(page, 'New chat').click()
  await picker.click()
  await button(page, 'gpt-6.3-astra via codeo').click()
  await send(page, 'Second room')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await button(page, 'Open room First room').click()
  await expect(picker).toContainText('Codex · gpt-6.3-astra')
  await picker.click()
  await button(page, 'claude-opus-5-6').click()
  await button(page, 'Open room Second room').click()
  await expect(picker).toContainText('Codeo · gpt-6.3-astra')
  await button(page, 'New chat').click()
  await expect(picker).toContainText('Claude Code · claude-opus-5-6')
  await button(page, 'Open room First room').click()
  await expect(picker).toContainText('Claude Code · claude-opus-5-6')
  const pending = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('room-models') ?? 'null'),
  )
  expect(pending).toEqual([[expect.any(String), { provider: 'claude', model: 'claude-opus-5-6' }]])
  await page.reload()
  await expect(picker).toContainText('Claude Code · claude-opus-5-6')
  await send(page, 'Confirm my selection')
  await expect(page.getByRole('article').last()).toContainText('Claude Code · claude-opus-5-6')
  await expect(button(page, 'Copy reply')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('room-models'))).toBeNull()

  await button(page, 'Open room Second room').click()
  await app.restart({ codeo: false })
  await page.reload()
  await expect(
    page.getByText('codeo · gpt-6.3-astra is unavailable.', { exact: false }),
  ).toBeVisible()
  await composer.fill('Choose a route first')
  await expect(button(page, 'Send message')).toBeDisabled()
  await composer.press('Enter')
  await expect(composer).toHaveValue('Choose a route first')
  await picker.click()
  await button(page, 'gpt-6.3-astra').click()
  await expect(picker).toContainText('Codex · gpt-6.3-astra')
  await expect(button(page, 'Send message')).toBeEnabled()
  await button(page, 'Settings').click()
  await button(page, 'Disconnect this device').click()
  await button(page, 'Disconnect').click()
  await expect(page.getByLabel('One-time code')).toBeVisible()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('room-models'))).toBeNull()
})
