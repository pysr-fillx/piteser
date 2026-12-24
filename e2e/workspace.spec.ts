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
  await button(page, 'Choose a model').click()
  await page.getByPlaceholder('Find a model or provider').fill('deepseek')
  await button(page, 'deepseek-v4-flash').click()
  await send(page, 'Add a task: Proofread release notes')
  await expect(button(page, 'Allow once')).toBeVisible()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(page.getByText('Codeo · deepseek-v4-flash').first()).toBeVisible()
  await button(page, 'Tasks').click()
  await expect(page.getByText('Your task list is empty.')).toBeVisible()
  await closePanel(page)
  await button(page, 'Allow once').click()
  await expect(page.getByText('completed', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 466, height: 678 })
  await button(page, 'Open sidebar').click()
  await button(page, 'Tasks').click()
  await button(page, 'Complete Proofread release notes').click()
  await expect(button(page, 'Reopen Proofread release notes')).toBeVisible()
  await closePanel(page)
  await page.reload()
  await expect(page.getByText('completed', { exact: true })).toBeVisible()
  await expect(button(page, 'Choose a model')).toContainText('deepseek-v4-flash')
})

test('search, memory, themes, revocation and private data excluded from Cache Storage', async ({
  app,
  page,
}) => {
  await open(page, app)
  const nav = page.getByRole('navigation')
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
    await expect(page.getByText('Run stopped.')).toBeVisible()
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
    Object.defineProperty(window.visualViewport, 'height', { value: 174, configurable: true })
    window.visualViewport?.dispatchEvent(new Event('resize'))
  })
  await expect(button(page, 'Choose a model')).toBeHidden()
  await expect(button(page, 'Open sidebar')).toBeHidden()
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
    Reflect.deleteProperty(window.visualViewport!, 'height')
    window.visualViewport?.dispatchEvent(new Event('resize'))
  })
  await expect(button(page, 'Copy reply')).toBeVisible()
})
