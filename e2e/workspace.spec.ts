import { createECDH, randomBytes } from 'node:crypto'
import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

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
  await expect(button(page, 'Create task')).toBeVisible()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(page.getByText('Codeo · deepseek-v4-flash').first()).toBeVisible()
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  await expect(page.getByText('Your task list is empty.')).toBeVisible()
  await closePanel(page)
  await button(page, 'Back to chat').click()
  await button(page, 'Create task').click()
  await expect(page.getByText('completed', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 466, height: 678 })
  await button(page, 'Open sidebar').click()
  await button(page, 'Tools').click()
  await button(page, 'Tasks').click()
  await button(page, 'Complete Proofread release notes').click()
  await expect(button(page, 'Reopen Proofread release notes')).toBeVisible()
  await closePanel(page)
  await button(page, 'Open sidebar').click()
  await button(page, 'Open chat Add a task: Proofread release notes').click()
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
  await button(page, 'Search GitHub').click()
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
    await expect(button(mobile, 'Inbox')).toContainText('1')
    await button(mobile, 'Inbox').click()
    await button(mobile, 'Review request').click()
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
  await button(page, 'Tools').click()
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
  await expect(button(page, 'Open sidebar')).toBeHidden()
  await input.fill('Check the dates\nReview the plan\nConfirm tomorrow')
  await expect
    .poll(() => input.evaluate((node) => node.scrollHeight - node.clientHeight))
    .toBeLessThanOrEqual(1)
  await expect(input).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
  await input.fill('Show my tasks')
  const send = button(page, 'Send message')
  // Wait for WebKit to reflow the textarea after its content changes.
  await expect.poll(async () => (await input.boundingBox())?.width).toBeGreaterThan(195)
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

test('the phone briefing opens private chats with searchable previews, synced pins and separate drafts', async ({
  app,
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await pair(page, app)
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await expect(page.getByRole('region', { name: 'Private briefing' })).toBeVisible()
  await expect(page.getByPlaceholder('Ask Piteser privately…')).toBeInViewport()
  await button(page, 'Open sidebar').click()
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible()
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Agents', exact: true })).toBeInViewport()
  await expect(page.getByRole('link', { name: 'Work', exact: true })).toBeInViewport()
  await expect(page.getByRole('navigation', { name: 'Workspace' })).not.toContainText('Board')
  await expect(button(page, 'Tools')).toBeInViewport()
  await button(page, 'New chat').click()
  await send(page, 'Weekend plans')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await button(page, 'Open sidebar').click()
  await expect(button(page, 'Open chat Weekend plans')).toContainText('You have a clear schedule.')
  await button(page, 'Chat options for Weekend plans').click()
  await page.getByRole('menuitem', { name: 'Rename chat' }).click()
  const name = page.getByLabel('Chat name')
  await expect(name).toHaveValue('Weekend plans')
  await name.fill('  ')
  await expect(button(page, 'Save')).toBeDisabled()
  await name.fill('  Thursday  ')
  await button(page, 'Save').click()
  await button(page, 'Chat options for Thursday').click()
  await page.getByRole('menuitem', { name: 'Pin chat' }).click()
  const pinned = page.getByRole('region', { name: 'Pinned' })
  await expect(pinned).toContainText('Thursday')
  await button(page, 'New chat').click()
  await send(page, 'Budget review')
  await expect(button(page, 'Copy reply')).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message Piteser' })
  await composer.fill('Put this on Friday')
  await button(page, 'Open sidebar').click()
  const search = page.getByRole('searchbox', { name: 'Search chats' })
  await search.fill('thurs')
  await expect(button(page, 'Open chat Thursday')).toBeVisible()
  await expect(button(page, 'Open chat Budget review')).toBeHidden()
  await search.fill('clear schedule')
  await expect(button(page, 'Open chat Thursday')).toBeVisible()
  await search.fill('friday')
  await expect(button(page, 'Open chat Budget review')).toContainText('Draft · Put this on Friday')
  await search.fill('nothing to see')
  await expect(page.getByText('No chats found.')).toBeVisible()
  await search.clear()
  await button(page, 'Open chat Thursday').click()
  await expect(composer).toHaveValue('')
  await composer.fill('Keep this draft on Thursday')
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(pinned).toContainText('Thursday')
  await expect(composer).toHaveValue('Keep this draft on Thursday')
  await sidebar(page, 'Board')
  await expect(button(page, 'New post')).toBeVisible()
  await button(page, 'Back to chat').click()
  await expect(composer).toHaveValue('Keep this draft on Thursday')
  await button(page, 'Open chat Budget review').click()
  await page.setViewportSize({ width: 466, height: 678 })
  await expect(composer).toHaveValue('Put this on Friday')
  await button(page, 'Open sidebar').click()
  await page.reload()
  await expect(pinned).toContainText('Thursday')
  await expect(page.getByText('Draft ·')).toHaveCount(0)
  await button(page, 'Chat options for Thursday').click()
  await page.getByRole('menuitem', { name: 'Unpin chat' }).click()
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
    'Your chosen model receives recent messages, saved memories and open tasks.',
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

test('Duo chat aligns both speakers and composer across unfolding, rotation and keyboard changes', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 466, height: 678 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await open(page, app)
  async function createTask(title: string) {
    const response = await page.request.post(app.origin + '/api/commands', {
      headers: { Origin: app.origin },
      data: { requestId: crypto.randomUUID(), command: { type: 'task.create', title } },
    })
    expect(response.ok()).toBe(true)
  }
  for (const title of [
    'Confirm which two teams will try the first version.',
    'Send the welcome message and check instructions on a small screen.',
    'Schedule a short check-in with the volunteers.',
    'Prepare a feedback form for each participant.',
    'Write down the decisions before the rollout.',
  ])
    await createTask(title)
  await send(page, 'What should we finish before the pilot?')
  await expect(page.getByRole('article').getByRole('listitem')).toHaveCount(5, { timeout: 10000 })
  await expect(button(page, 'Stop reply')).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message Piteser' })
  const draft = 'Keep this across both rotations'
  await composer.fill(draft)
  await expect(composer).toHaveValue(draft)
  await expect(button(page, 'Queue follow-up')).toBeEnabled()
  // A task event releases the fixture's last stream checkpoint. Verify that
  // completing the reply preserves the draft before changing the viewport.
  await createTask('Review the pilot plan')
  await expect(button(page, 'Copy reply')).toBeVisible()
  await expect(button(page, 'Send message')).toBeEnabled()
  await expect(composer).toHaveValue(draft)
  // WebKit can publish a delayed viewport event as the display rotates.
  // Keep the simulated hardware inset in force through that event.
  await page.addStyleTag({
    content: `
      :root { --bottom:34px; --right:84px; }
      @media (width:669px) { :root { --top:82px !important; --right:0px !important; } }
    `,
  })
  for (const [width, height, top, right] of [
    [466, 678, 0, 84],
    [951, 669, 0, 84],
    [669, 951, 82, 0],
    [951, 669, 0, 84],
    [466, 678, 0, 84],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(button(page, width === 951 ? 'Close sidebar' : 'Open sidebar')).toBeVisible()
    await expect(page.locator('#root')).toHaveCSS('padding-right', right + 'px')
    await expect(page.locator('#root')).toHaveCSS('height', height + 'px')
    await expect(composer).toHaveValue(draft)
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const composer = rect('.composer')
      const bubble = rect('article > p')
      const reply = rect('article .prose')
      const header = rect('main > header')
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
      return {
        start: sidebar?.right ?? 0,
        top: header.top,
        bottom: composer.bottom,
        left: composer.left,
        right: composer.right,
        bubbleLeft: bubble.left,
        leftEdges: [header.left, reply.left],
        rightEdges: [header.right, reply.right, bubble.right],
        width: document.body.scrollWidth,
      }
    })
    expect(layout.width).toBeLessThanOrEqual(width)
    expect(layout.top).toBeGreaterThanOrEqual(top)
    expect(layout.bottom).toBeLessThanOrEqual(height - 34)
    expect(layout.bottom).toBeGreaterThanOrEqual(height - 48)
    expect(layout.left - layout.start).toBeGreaterThanOrEqual(12)
    expect(layout.left - layout.start).toBeLessThanOrEqual(54)
    expect(layout.left - layout.start).toBeCloseTo(width - right - layout.right, 0)
    expect(layout.bubbleLeft).toBeGreaterThan(layout.left)
    for (const edge of layout.leftEdges) expect(edge).toBeCloseTo(layout.left, 0)
    for (const edge of layout.rightEdges) expect(edge).toBeCloseTo(layout.right, 0)
    if (width === 669) {
      await button(page, 'Choose a model').click()
      const picker = (await page.getByRole('dialog').boundingBox())!
      expect(picker.width).toBeLessThanOrEqual(520)
      expect(picker.x * 2 + picker.width).toBeCloseTo(width, 0)
      await closePanel(page)
      await composer.focus()
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport, 'height', { value: 410, configurable: true })
        window.visualViewport?.dispatchEvent(new Event('resize'))
      })
      await expect(page.locator('#root')).toHaveCSS('height', '410px')
      const action = (await button(page, 'Send message').boundingBox())!
      expect(action.y + action.height).toBeLessThanOrEqual(410)
      await expect(composer).toHaveValue(draft)
      await composer.blur()
      await page.evaluate(() => {
        Reflect.deleteProperty(window.visualViewport!, 'height')
        window.dispatchEvent(new Event('pageshow'))
      })
      await expect(page.locator('#root')).toHaveCSS('height', '951px')
      const restored = (await page.locator('.composer').boundingBox())!
      expect(951 - restored.y - restored.height).toBeGreaterThanOrEqual(34)
      expect(951 - restored.y - restored.height).toBeLessThanOrEqual(48)
    }
  }
})

test('Board notifications open the list and leave an open draft intact', async ({ app, page }) => {
  await open(page, app)
  const notify = () =>
    page.evaluate(() =>
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: { open: 'board' } }),
      ),
    )
  await notify()
  await button(page, 'New post').click()
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('Pilot review')
  await page.getByLabel('Post body').fill('What did we learn?')
  await notify()
  await expect(title).toHaveValue('Pilot review')
  await button(page, 'Publish post').click()
  await expect(button(page, 'Back to Board')).toBeVisible()
  await notify()
  await expect(button(page, 'New post')).toBeVisible()
  await button(page, 'Pilot review').click()
  await expect(button(page, 'Back to Board')).toBeVisible()
  await button(page, 'Back to chat').click()
  await page.goto('about:blank')
  await page.goto(app.origin + '/#board')
  await expect(button(page, 'New post')).toBeVisible()
  await expect(button(page, 'Pilot review')).toBeVisible()
  await expect(page).toHaveURL(app.origin + '/console?view=board')
  await expect(button(page, 'Board')).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => sessionStorage.getItem('discussion'))).toBeNull()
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
  await button(page, 'Open chat First room').click()
  await expect(picker).toContainText('Codex · gpt-6.3-astra')
  await picker.click()
  await button(page, 'claude-opus-5-6').click()
  await button(page, 'Open chat Second room').click()
  await expect(picker).toContainText('Codeo · gpt-6.3-astra')
  await button(page, 'New chat').click()
  await expect(picker).toContainText('Claude Code · claude-opus-5-6')
  await button(page, 'Open chat First room').click()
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

  await button(page, 'Open chat Second room').click()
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

test.describe('Installed Duo with a layout viewport shorter than its display', () => {
  test.use({
    viewport: { width: 669, height: 869 },
    screen: { width: 669, height: 951 },
    hasTouch: true,
    isMobile: true,
    colorScheme: 'dark',
  })
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true })
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    })
  })
  test('the composer remeasures a wrapping draft and ignores a briefly narrow placeholder', async ({
    app,
    page,
  }) => {
    await open(page, app)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await send(page, 'Review the trip')
    await expect(button(page, 'Copy reply')).toBeVisible()
    const input = page.getByRole('textbox', { name: 'Message Piteser' })
    const prompt = 'Please check if we still have time to review the pilot together tomorrow.'
    await input.fill(prompt)
    const start = await input.evaluate(async (node) => {
      await document.fonts.ready
      return { height: node.clientHeight, width: node.clientWidth }
    })
    // Verify each width change before measuring wrapping. The viewport
    // stays fixed so this only exercises changes to the field itself.
    async function resize(width: number | null) {
      // Change the available space on the parent, as a real pane resize
      // would. WebKit can discard inline width changes on a focused field
      // while it updates the selection and native field sizing.
      await input.evaluate(async (node: HTMLTextAreaElement, size) => {
        const pane = node.parentElement!
        const inset = pane.offsetWidth - node.clientWidth
        if (size === null) pane.style.removeProperty('width')
        else pane.style.setProperty('width', size + inset + 'px', 'important')
        await new Promise(requestAnimationFrame)
      }, width)
      await expect.poll(() => input.evaluate((node) => node.clientWidth)).toBe(width ?? start.width)
    }
    // The textarea can briefly be very narrow while switching panes, even
    // when the window's compact breakpoint does not change.
    await resize(190)
    await expect
      .poll(() => input.evaluate((node) => node.clientHeight))
      .toBeGreaterThan(start.height)
    // This draft fits below the height cap. All its lines must be visible.
    await expect
      .poll(() => input.evaluate((node) => node.scrollHeight - node.clientHeight))
      .toBeLessThanOrEqual(1)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(prompt)
    await resize(null)
    await expect.poll(() => input.evaluate((node) => node.clientHeight)).toBe(start.height)
    await resize(24)
    await input.fill('')
    await expect.poll(() => input.evaluate((node) => node.clientHeight)).toBeLessThanOrEqual(44)
    await resize(null)
    await expect.poll(() => input.evaluate((node) => node.clientHeight)).toBeLessThanOrEqual(44)
    await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    expect(errors).toEqual([])
  })
  test('folding with a keyboard dismisses it without losing the draft or selection', async ({
    app,
    page,
  }) => {
    await open(page, app)
    await send(page, 'Check for updates')
    await expect(button(page, 'Copy reply')).toBeVisible()
    const input = page.getByRole('textbox', { name: 'Message Piteser' })
    const draft = 'Please check these dates'
    await input.fill(draft)
    for (const [from, typing, width, height] of [
      [669, 601, 951, 669],
      [951, 340, 466, 678],
      [466, 341, 669, 869],
    ] as const) {
      await input.focus()
      await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(7, 12))
      await page.setViewportSize({ width: from, height: typing })
      await expect(input).toBeFocused()
      await expect(page.locator('html')).toHaveAttribute('data-keyboard', '')
      // Pinching while typing changes visual width and scale only.
      await page.evaluate(() => {
        const vv = window.visualViewport!
        Object.defineProperty(vv, 'scale', { value: 2, configurable: true })
        Object.defineProperty(vv, 'width', { value: vv.width / 2, configurable: true })
        vv.dispatchEvent(new Event('resize'))
      })
      await expect(input).toBeFocused()
      // WebKit can still report a non-unit visual scale when a real layout
      // resize arrives. Focus must clear before another viewport event.
      await page.setViewportSize({ width, height })
      await expect(input).not.toBeFocused()
      await page.evaluate(() => {
        const vv = window.visualViewport!
        Reflect.deleteProperty(vv, 'scale')
        Reflect.deleteProperty(vv, 'width')
        vv.dispatchEvent(new Event('resize'))
      })
      await expect(input).toHaveValue(draft)
      expect(
        await input.evaluate((node: HTMLTextAreaElement) =>
          node.value.slice(node.selectionStart, node.selectionEnd),
        ),
      ).toBe('check')
      await expect(page.locator('html')).not.toHaveAttribute('data-keyboard', '')
      await expect(page.locator('main > header')).toBeInViewport({ ratio: 1 })
      await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    }
    await button(page, 'Send message').tap()
    await expect(page.getByRole('article')).toHaveCount(2)
    await expect(page.getByRole('article').last()).toContainText(draft)
  })
  test('a fresh install clears its keyboard and fits the cover after rotating', async ({
    app,
    page,
  }) => {
    await open(page, app)
    // A fresh icon starts below the status bar. Its safe area at the top
    // is zero. Emulate the large viewport lagging behind a fold.
    await page.addStyleTag({
      content: `
        :root { --bottom:34px; --expanded-height:951px; }
        @media (width:466px) or (width:951px) { :root { --right:84px; } }
      `,
    })
    const input = page.getByRole('textbox', { name: 'Message Piteser' })
    await expect(page.locator('#root')).toHaveCSS('padding-bottom', '34px')
    await expect(button(page, 'Tasks')).toBeInViewport({ ratio: 1 })
    await input.fill('Check my draft')
    await page.setViewportSize({ width: 669, height: 601 })
    await expect(button(page, 'Tasks')).toBeHidden()
    await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    await input.blur()
    await page.setViewportSize({ width: 669, height: 869 })
    await expect(button(page, 'Tasks')).toBeInViewport({ ratio: 1 })
    await button(page, 'Send message').click()
    await expect(button(page, 'Copy reply')).toBeVisible()
    await input.fill('Keep this draft')
    for (const [width, height] of [
      [951, 587],
      [466, 678],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect(page.locator('body')).toHaveCSS('height', height + 'px')
      await expect(page.locator('main > header')).toBeInViewport({ ratio: 1 })
      await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
      await expect(input).toHaveValue('Keep this draft')
    }
    // These are the two inner and visual heights measured on the installed
    // cover during a fold. Its fixed viewport and clientHeight stay at 678.
    for (const invalid of [-33554432, 0]) {
      await page.evaluate((value) => {
        const height = { value, configurable: true }
        Object.defineProperty(window, 'innerHeight', height)
        Object.defineProperty(window.visualViewport, 'height', height)
        Object.defineProperty(window.visualViewport, 'offsetTop', { value: 82, configurable: true })
        window.visualViewport?.dispatchEvent(new Event('resize'))
      }, invalid)
      await expect(page.locator('#root')).toHaveCSS('height', '678px')
      await expect(page.locator('#root')).toHaveCSS('top', '0px')
      await expect(button(page, 'Open sidebar')).toBeInViewport({ ratio: 1 })
      await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
      await expect(input).toHaveValue('Keep this draft')
    }
    await page.evaluate(() => {
      Reflect.deleteProperty(window, 'innerHeight')
      Reflect.deleteProperty(window.visualViewport!, 'height')
      Reflect.deleteProperty(window.visualViewport!, 'offsetTop')
      window.visualViewport?.dispatchEvent(new Event('resize'))
    })
    await page.setViewportSize({ width: 951, height: 669 })
    await expect(page.locator('#root')).toHaveCSS('height', '669px')
    await expect(input).toHaveValue('Keep this draft')
    await button(page, 'Send message').click()
    await expect(button(page, 'Copy reply')).toHaveCount(2)
  })
  test('the status bar is counted once and all controls fit the installed viewport', async ({
    app,
    page,
  }) => {
    await open(page, app)
    // Playwright maps all viewport units to the same size. In an installed
    // iOS app 100lvh includes the status bar while 100dvh excludes it.
    await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveCount(0)
    await expect(page.locator('html')).toHaveCSS('--expanded-height', '100lvh')
    await page.addStyleTag({
      content: ':root { --top:82px; --bottom:34px; --expanded-height:951px; }',
    })
    await send(page, 'Check the release notes')
    await expect(button(page, 'Copy reply')).toBeVisible()
    await expect(page.locator('#root')).toHaveCSS('padding-top', '82px')
    const frame = await page.evaluate(() => ({
      screen: screen.height,
      layout: document.documentElement.clientHeight,
      header: document.querySelector('main > header')!.getBoundingClientRect().top,
      gap:
        visualViewport!.height -
        document.querySelector('.composer')!.getBoundingClientRect().bottom,
    }))
    expect(frame.screen).toBe(951)
    expect(frame.layout).toBe(869)
    expect(frame.header).toBe(82)
    // The other 82px at the physical bottom are outside WebKit's hit area.
    expect(frame.gap).toBeGreaterThanOrEqual(6)
    expect(frame.gap).toBeLessThanOrEqual(12)
    const input = page.getByRole('textbox', { name: 'Message Piteser' })
    await input.fill('Confirm the dates')
    await page.evaluate(() => {
      // The Screen API can still report the folded cover after unfolding.
      Object.defineProperty(screen, 'width', { value: 466, configurable: true })
      Object.defineProperty(screen, 'height', { value: 678, configurable: true })
      // The software keyboard shrinks both heights. The floating Done bar
      // covers the bottom 58px of the remaining viewport.
      const height = { value: 601, configurable: true }
      Object.defineProperty(window, 'innerHeight', height)
      Object.defineProperty(document.documentElement, 'clientHeight', height)
      Object.defineProperty(window.visualViewport, 'height', height)
      document.documentElement.style.setProperty('--expanded-height', '601px')
      window.visualViewport?.dispatchEvent(new Event('resize'))
    })
    await expect(page.locator('#root')).toHaveCSS('height', '601px')
    const composer = (await page.locator('.composer').boundingBox())!
    expect(composer.y + composer.height).toBeLessThanOrEqual(543)
    expect(composer.y + composer.height).toBeGreaterThanOrEqual(525)
    await button(page, 'Send message').click()
    await page.evaluate(() => {
      Reflect.deleteProperty(window, 'innerHeight')
      Reflect.deleteProperty(document.documentElement, 'clientHeight')
      Reflect.deleteProperty(window.visualViewport!, 'height')
      document.documentElement.style.removeProperty('--expanded-height')
      window.visualViewport?.dispatchEvent(new Event('resize'))
    })
    await expect(button(page, 'Copy reply')).toHaveCount(2)
    await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'Inbox')).toBeInViewport({ ratio: 1 })
    await button(page, 'Inbox').click()
    await expect(button(page, 'Close inbox')).toBeInViewport({ ratio: 1 })
    await button(page, 'Close inbox').click()
    for (const label of ['Board', 'Tools'] as const) {
      await button(page, 'Open sidebar').click()
      if (label === 'Board') {
        const work = page.getByRole('link', { name: 'Work', exact: true })
        await expect(work).toBeInViewport({ ratio: 1 })
        await work.click()
      }
      await expect(button(page, label)).toBeInViewport({ ratio: 1 })
      await button(page, label).click()
      await expect(button(page, 'Back to chat')).toBeInViewport({ ratio: 1 })
      await button(page, 'Back to chat').click()
      await expect(button(page, 'Send message')).toBeInViewport({ ratio: 1 })
    }
  })
})
