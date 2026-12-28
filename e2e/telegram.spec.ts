import { test as base, expect, type Page, type Request } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'
import { sidebar } from './navigation.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const draft = (page: Page) => page.getByRole('textbox', { name: 'Telegram draft' })
const target = { accountId: '701', roomId: '202' }
const latest = 'Can we meet by the river at noon?'
const original = 'Hi Mali! I can bring the maps tomorrow.'

async function pair(page: Page, app: Fixture) {
  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await button(page, 'Connect device').click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  await sidebar(page, 'Tools')
  const requests: Request[] = []
  page.on('request', (request) => {
    if (request.url().startsWith(app.origin + '/api/')) requests.push(request)
  })
  await button(page, 'Telegram · Scribe').click()
  return (path: string) => requests.filter((r) => new URL(r.url()).pathname === '/api/' + path)
}

async function grant(page: Page, name = 'Mali') {
  await button(page, 'Review access to ' + name).click()
  await button(page, 'Allow and open').click()
  await expect(page.getByRole('region', { name: 'Telegram messages' })).toBeVisible()
}

async function stores(page: Page) {
  return page.evaluate(async () => {
    window.dispatchEvent(new Event('piteser:reload'))
    const cache = await Promise.all(
      (await caches.keys()).map(async (name) =>
        (await (await caches.open(name)).keys()).map((request) => request.url),
      ),
    )
    return JSON.stringify([
      localStorage,
      sessionStorage,
      document.title,
      cache,
      await (await fetch('/api/state')).json(),
    ])
  })
}

test('Scribe setup stays separate from team bots and accepts no account credentials', async ({
  app,
  page,
}) => {
  const sent = await pair(page, app)
  await expect(page.getByRole('heading', { name: 'Set up Scribe' })).toBeVisible()
  const panel = page.getByRole('dialog')
  await expect(panel).toContainText('npm run telegram:login')
  await expect(panel).toContainText('PITESER_TDLIB=1')
  await expect(panel.locator('input, textarea')).toHaveCount(0)
  await button(page, 'Check connection').click()
  await expect.poll(() => sent('telegram').length).toBe(2)
  expect(sent('telegram/events')).toHaveLength(0)
  await button(page, 'Close Scribe').click()
  await button(page, 'Agent directory').click()
  await expect(panel).not.toContainText('Scribe')
})

test('room access, visible receipts, cursors and a reviewed reply use the exact account and text', async ({
  app,
  page,
}) => {
  await app.restart({ scribe: true })
  const sent = await pair(page, app)
  await button(page, 'More rooms').click()
  await expect(page.getByText('No supported rooms on this page.')).toBeVisible()
  await button(page, 'More rooms').click()
  await expect(button(page, 'Review access to Saved Messages')).toBeVisible()
  await button(page, 'Previous rooms').click()
  await expect(page.getByText('No supported rooms on this page.')).toBeVisible()
  await button(page, 'Previous rooms').click()
  await button(page, 'Review access to Mali').click()
  await expect(page.getByRole('dialog')).toContainText('read receipts')
  expect(sent('telegram/messages')).toHaveLength(0)
  expect(sent('telegram/view')).toHaveLength(0)
  await button(page, 'Allow and open').click()
  await expect(page.getByText(latest)).toBeInViewport({ ratio: 1 })
  expect(sent('telegram/access')[0]!.postDataJSON()).toEqual({ ...target, approve: true })
  const receipts = () =>
    sent('telegram/view').flatMap((request) => request.postDataJSON().messageIds)
  await expect.poll(receipts).toContain('28')
  expect(receipts()).not.toContain('10')
  await page.getByText('Trip idea 1', { exact: true }).scrollIntoViewIfNeeded()
  await expect.poll(receipts).toContain('10')
  await button(page, 'Older messages').click()
  await expect(page.getByText('No supported messages on this page.')).toBeVisible()
  await button(page, 'Older messages').click()
  await expect(page.getByText('Our first trip was in May.')).toBeVisible()
  await button(page, 'Latest messages').click()
  await button(page, 'Reply to Mali · 28').click()
  const first = '  Yes, noon works.\nSee you there!  '
  await draft(page).fill(first)
  await button(page, 'Review').click()
  await expect(page.getByRole('dialog')).toContainText('Ari Demo · 701')
  await expect(page.getByRole('dialog')).toContainText('Mali · 202')
  await expect(page.getByText(latest)).toBeVisible()
  await expect(page.getByText(first)).toBeVisible()
  expect(sent('telegram/draft')[0]!.postDataJSON()).toEqual({
    ...target,
    text: first,
    replyTo: '28',
  })
  expect(sent('telegram/decide')).toHaveLength(0)
  await button(page, 'Edit').click()
  await expect(draft(page)).toHaveValue(first)
  const second = '  เจอกันตอนเที่ยงนะ\nSee you there!  '
  await draft(page).fill(second)
  await button(page, 'Review').click()
  await button(page, 'Send to Telegram').click()
  await expect(page.getByText('Sent. Refresh to see the latest messages.')).toBeVisible()
  expect(sent('telegram/draft')[1]!.postDataJSON()).toEqual({
    ...target,
    text: second,
    replyTo: '28',
  })
  const decisions = sent('telegram/decide').map((r) => r.postDataJSON())
  expect(decisions).toEqual(
    [false, true].map((approve) => ({ ...target, approve, revision: expect.any(String) })),
  )
  expect(decisions[1].revision).not.toBe(decisions[0].revision)
  expect(sent('telegram/messages')).toHaveLength(4)
  await button(page, 'Refresh messages').click()
  await expect(page.getByText(second)).toBeVisible()
  await expect(page.getByText('Sent. Refresh to see the latest messages.')).toHaveCount(0)
  await expect(draft(page)).toHaveValue('')
  const stored = await stores(page)
  for (const privateData of ['Mali', latest, 'เจอกันตอนเที่ยงนะ', '/api/telegram'])
    expect(stored).not.toContain(privateData)
  expect(sent('agent')).toHaveLength(0)
  await button(page, 'Back to Telegram rooms').click()
  await button(page, 'Revoke access to Mali').click()
  await button(page, 'Revoke room access').click()
  await expect(button(page, 'Review access to Mali')).toBeVisible()
  expect(sent('telegram/messages')).toHaveLength(5)
})

test('only owner examples build a local English and Thai guide, distinct from Telegram counts', async ({
  browser,
  app,
  page,
}) => {
  await app.restart({ scribe: true })
  const sent = await pair(page, app)
  await grant(page)
  await button(page, 'Message counts').click()
  await expect(page.getByText(original)).toBeVisible()
  await expect(page.getByText('Shared from the hiking group')).toHaveCount(0)
  await expect(page.getByText(latest)).toHaveCount(0)
  await page.getByLabel('Include message 1').check()
  await expect(button(page, 'Calculate counts')).toBeDisabled()
  await page.getByLabel(/I wrote the selected messages/).check()
  await button(page, 'Calculate counts').click()
  await expect(page.getByText('Writing counts')).toBeVisible()
  expect(sent('telegram/style')[0]!.postDataJSON()).toEqual({
    ...target,
    messageIds: ['27'],
    original: true,
  })
  await button(page, 'Back to composer').click()
  await button(page, 'Writing guide').click()
  await expect(button(page, 'Remember guide on this device')).toHaveCount(0)
  const sample = 'สวัสดีค่ะ 🙂\nพรุ่งนี้เจอกัน'
  await page.getByLabel('Original writing example').fill(sample)
  await button(page, 'Add example').click()
  await expect(page.getByText('Open with a short greeting.')).toBeVisible()
  await expect(page.getByText('Use an emoji to convey tone.')).toBeVisible()
  await expect(page.getByText('Put separate ideas on separate lines.')).toBeVisible()
  expect(await stores(page)).not.toContain('scribe:owner-guide')
  await button(page, 'Remember guide on this device').click()
  await button(page, 'Clear examples').click()
  await expect(page.getByText('Saved guide', { exact: true })).toBeVisible()
  await button(page, 'Back to composer').click()
  await draft(page).fill('See you tonight')
  const summary = page.getByText(/3 words · usually/)
  await summary.click()
  await expect(page.getByText('You usually start with a greeting.')).toBeVisible()
  await expect(page.getByText(latest)).toBeInViewport({ ratio: 1 })
  await draft(page).fill('สวัสดีค่ะ คืนนี้เจอกันนะ')
  await expect(page.getByText('You usually start with a greeting.')).toHaveCount(0)
  await expect(page.getByText('You often include an emoji.')).toBeVisible()
  const stored = await stores(page)
  expect(stored).toContain('scribe:owner-guide')
  for (const raw of [
    'สวัสดีค่ะ',
    'คืนนี้เจอกันนะ',
    'พรุ่งนี้เจอกัน',
    'withEmoji',
    'Mali',
    original,
    '/api/telegram',
  ])
    expect(stored).not.toContain(raw)
  expect(sent('telegram/draft')).toHaveLength(0)
  expect(sent('agent')).toHaveLength(0)
  // Simulate a re-pair on a device that still has an older guide. Even the
  // same Telegram account cannot reuse it under a different paired session.
  const copy = await page.evaluate(() => localStorage.getItem('scribe:owner-guide')!)
  const other = await browser.newPage()
  try {
    await pair(other, app)
    await other.evaluate((value) => localStorage.setItem('scribe:owner-guide', value), copy)
    await button(other, 'Open Mali').click()
    await button(other, 'Writing guide').click()
    await expect(other.getByLabel('Original writing example')).toBeVisible()
    await expect(button(other, 'Delete saved guide')).toHaveCount(0)
    await expect(other.getByText('Saved guide', { exact: true })).toHaveCount(0)
  } finally {
    await other.close()
  }
  await button(page, 'Close Scribe').click()
  await button(page, 'Telegram · Scribe').click()
  await button(page, 'Open Mali').click()
  await expect(draft(page)).toHaveValue('')
  await button(page, 'Writing guide').click()
  await expect(page.getByText('Saved guide', { exact: true })).toBeVisible()
  await button(page, 'Delete saved guide').click()
  expect(await stores(page)).not.toContain('scribe:owner-guide')
})

test('access and activity on a second paired device preserve drafts until a room is revoked', async ({
  app,
  browser,
  page,
}) => {
  await app.restart({ scribe: true })
  const sent = await pair(page, app)
  await grant(page)
  const pending = 'Private response awaiting review'
  await draft(page).fill(pending)
  const other = await browser.newPage()
  try {
    const elsewhere = await pair(other, app)
    await expect(button(other, 'Open Mali')).toBeVisible()
    const revalidated = page.waitForResponse((r) =>
      r.url().startsWith(app.origin + '/api/telegram?'),
    )
    await grant(other, 'Lunch club')
    await revalidated
    await expect(draft(page)).toHaveValue(pending)
    await draft(other).fill('See you at the café')
    await button(other, 'Review').click()
    await button(other, 'Send to Telegram').click()
    await expect(button(page, 'New Telegram activity · Refresh')).toBeVisible()
    await expect(draft(page)).toHaveValue(pending)
    expect(sent('telegram/messages')).toHaveLength(1)
    await button(page, 'Review').click()
    await expect(button(page, 'Send to Telegram')).toBeVisible()
    await button(other, 'Back to Telegram rooms').click()
    await button(other, 'Revoke access to Mali').click()
    await button(other, 'Revoke room access').click()
    await expect(button(other, 'Review access to Mali')).toBeVisible()
    expect(elsewhere('telegram/messages')).toHaveLength(1)
    await expect(page.getByRole('alert')).toContainText('Room access changed')
    await expect(page.getByText(pending)).toHaveCount(0)
    await expect(button(page, 'Send to Telegram')).toHaveCount(0)
    expect(sent('telegram/decide').some((r) => r.postDataJSON().approve)).toBe(false)
    await button(page, 'Reopen Scribe').click()
    await expect(button(page, 'Review access to Mali')).toBeVisible()
    await button(page, 'Revoke all room access').click()
    expect(sent('telegram/revoke-all')).toHaveLength(0)
    await button(page, 'Revoke all access').click()
    await expect(button(page, 'Review access to Lunch club')).toBeVisible()
    await expect(button(other, 'Review access to Lunch club')).toBeVisible()
    expect(sent('telegram/revoke-all')[0]!.postDataJSON()).toEqual({
      accountId: '701',
      confirm: true,
    })
  } finally {
    await other.close()
  }
})

test('a lost event stream hides private content and a new grant cannot revive the old preview', async ({
  app,
  page,
  browser,
}) => {
  await app.restart({ scribe: true })
  // Simulate losing only the notification stream. Keep real paired HTTP
  // requests, permissions and a second browser session for both decisions.
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options)
        if (String(url) !== '/api/telegram/events') return
        window.addEventListener(
          'test:disconnect',
          () => {
            this.close()
            this.dispatchEvent(new Event('error'))
          },
          { once: true },
        )
        window.addEventListener('test:reconnect', () => this.dispatchEvent(new Event('open')), {
          once: true,
        })
      }
    }
  })
  const sent = await pair(page, app)
  await grant(page)
  await draft(page).fill('Discard after revocation')
  await button(page, 'Review').click()
  await expect(button(page, 'Send to Telegram')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('test:disconnect')))
  await expect(page.getByText('Reconnecting to Scribe…')).toBeVisible()
  await expect(page.getByText('Discard after revocation')).toBeHidden()
  await expect(button(page, 'Send to Telegram')).toBeHidden()
  const other = await browser.newPage()
  try {
    await pair(other, app)
    await button(other, 'Revoke access to Mali').click()
    await button(other, 'Revoke room access').click()
    await grant(other)
  } finally {
    await other.close()
  }
  await page.evaluate(() => window.dispatchEvent(new Event('test:reconnect')))
  await expect(page.getByRole('alert')).toContainText('Room access changed')
  await expect(page.getByText('Discard after revocation')).toHaveCount(0)
  expect(sent('telegram/messages')).toHaveLength(1)
  await button(page, 'Reopen Scribe').click()
  await button(page, 'Open Mali').click()
  await expect(draft(page)).toHaveValue('')
})

test('declines, uncertain delivery and going offline never queue or repeat a Telegram send', async ({
  app,
  page,
}) => {
  await app.restart({ scribe: true })
  const sent = await pair(page, app)
  await grant(page)
  const review = async (text: string) => {
    await draft(page).fill(text)
    const preview = page.waitForResponse(app.origin + '/api/telegram/draft')
    await button(page, 'Review').click()
    const { revision } = await (await preview).json()
    expect(revision).toEqual(expect.any(String))
    return revision as string
  }
  const decisions = () => sent('telegram/decide').map((request) => request.postDataJSON())
  const cancelled = await review('Unsent message')
  await button(page, 'Cancel draft').click()
  await expect(draft(page)).toHaveValue('')
  const uncertain = await review('Uncertain delivery')
  await button(page, 'Send to Telegram').click()
  await expect(page.getByText(/Delivery is uncertain/)).toBeVisible()
  await expect(draft(page)).toHaveValue('')
  await expect(button(page, 'Review')).toBeDisabled()
  await page.evaluate(() => {
    const request = window.fetch.bind(window)
    window.fetch = async (...args) => {
      if (args[0] === '/api/telegram/messages') {
        window.fetch = request
        return new Response(null, { status: 503 })
      }
      return request(...args)
    }
  })
  await button(page, 'Refresh messages').click()
  await expect(page.getByRole('alert')).toContainText('Delivery is uncertain.')
  await button(page, 'Reopen Scribe').click()
  await button(page, 'Open Mali').click()
  const abandoned = await review('Must disappear offline')
  await expect(button(page, 'Send to Telegram')).toBeVisible()
  expect(new Set([cancelled, uncertain, abandoned]).size).toBe(3)
  const explicit = [
    { ...target, revision: cancelled, approve: false },
    { ...target, revision: uncertain, approve: true },
  ]
  expect(decisions()).toEqual(explicit)
  await page.context().setOffline(true)
  await expect(page.getByRole('dialog')).toContainText('Scribe needs a connection')
  await expect(page.getByText('Must disappear offline')).toHaveCount(0)
  await page.context().setOffline(false)
  await button(page, 'Reopen Scribe').click()
  await button(page, 'Open Mali').click()
  await expect(draft(page)).toHaveValue('')
  expect(sent('telegram/draft')).toHaveLength(3)
  // If connectivity returns before the room unmount cleanup runs, it can
  // deny the abandoned preview once. No other decision may be queued or replayed.
  expect([
    explicit,
    [...explicit, { ...target, revision: abandoned, approve: false }],
  ]).toContainEqual(decisions())
})
