import { expect, test as base, type Page } from '@playwright/test'
import type { Workspace } from '@piteser/core'
import type { WorkRef } from '@piteser/core/operations/work'
import { serveWith, type Fixture } from './fixture.ts'

const operations = base.extend<{ app: Fixture }>({ app: serveWith({ operations: true }) })
const assistant = base.extend<{ app: Fixture }>({ app: serveWith({ specialists: true }) })

async function pair(page: Page, app: Fixture) {
  const response = await page.request.post(app.origin + '/api/session', {
    headers: { origin: app.origin },
    data: { code: app.code() },
  })
  expect(response.ok()).toBeTruthy()
}

async function state(page: Page, app: Fixture): Promise<Workspace> {
  return (await page.request.get(app.origin + '/api/state')).json()
}

async function fromWork(page: Page, app: Fixture, { kind, id }: WorkRef, panel: string) {
  await page.goto(app.origin + '/console?' + new URLSearchParams({ kind, id }))
  const link = page
    .getByRole('dialog', { name: 'Work details' })
    .getByRole('link', { name: panel, exact: true })
  await expect(link).toBeVisible()
  const href = await link.getAttribute('href')
  expect(href).toMatch(/^\/#review\//)
  await link.click()
  await expect(page).toHaveURL(app.origin + (panel === 'Open Board' ? '/console?view=board' : '/'))
  return app.origin + href
}

operations(
  'a grouped Slack follow-up, an assignment and a scheduled brief open their exact review panels',
  async ({ page, app, browser }) => {
    await pair(page, app)
    const before = await state(page, app)
    const commands: { type: string; id?: string }[] = []
    page.on('request', (request) => {
      if (request.url() === app.origin + '/api/commands')
        commands.push(request.postDataJSON().command)
    })
    const root = before.slackRequests!.find((m) => m.text.includes('A4 request'))!
    const follow = before.slackRequests!.find((m) =>
      m.text.startsWith('Did the specialist finish'),
    )!
    const link = await fromWork(page, app, { kind: 'slack', id: root.id }, 'Review Slack')
    expect(decodeURIComponent(link)).not.toContain(follow.text)
    const request = page.getByRole('dialog', { name: /Slack (mention|follow-up)/ })
    await expect(request).toContainText(follow.text)

    await page.setViewportSize({ width: 390, height: 844 })
    const task = before.tasks.find((t) => t.work?.status === 'failed')!
    await fromWork(page, app, { kind: 'task', id: task.id }, 'Review task')
    await expect(page.getByRole('dialog', { name: 'Review task' })).toContainText(task.title)
    const job = before.questions!.find((q) => q.scheduleId)!
    await fromWork(page, app, { kind: 'question', id: job.id }, 'Review brief')
    await expect(page.getByRole('dialog', { name: 'Review private brief' })).toContainText(
      job.workflow.title,
    )

    expect(commands).toEqual([])
    const run = before.discussions.find((p) => p.scheduleOrigin && p.assignment)!
    await fromWork(page, app, { kind: 'discussion', id: run.id }, 'Open Board')
    await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('button', { name: 'View summary' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('discussion'))).toBe(run.id)
    // Viewing a completed Board can acknowledge its read position.
    await page.goto(app.origin + '/console')
    const seen = commands.splice(0)
    for (const event of seen) expect(event).toMatchObject({ type: 'result.seen', id: run.id })

    // A second device dismisses the exact message while the original link
    // still exists. Never substitute the other pending item from this thread.
    const other = await browser.newContext()
    try {
      const device = await other.newPage()
      await pair(device, app)
      const response = await device.request.post(app.origin + '/api/commands', {
        headers: { origin: app.origin },
        data: {
          requestId: 'resolve-elsewhere',
          command: { type: 'slack.dismiss', id: follow.id, version: follow.version },
        },
      })
      expect(response.ok()).toBeTruthy()
    } finally {
      await other.close()
    }
    await page.goto(link)
    await expect(page.getByText(/This review changed or is unavailable/)).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.goto(app.origin + '/console')
    await page.goto(app.origin + '/#review/%not-an-id')
    await expect(page.getByText(/This review changed or is unavailable/)).toBeVisible()
    for (const event of commands) expect(event).toMatchObject({ type: 'result.seen', id: run.id })
  },
)

for (const [prompt, ready, link, title] of [
  ['Ask Planner to draft a plan', 'Delegate once', 'Review action', 'Review request'],
  ['Please delegate the CashMine release review', 'Review team', 'Review team', 'Delegate work'],
] as const) {
  assistant('Work opens ' + title + ' without initiating the action', async ({ app, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await pair(page, app)
    await page.goto(app.origin)
    await page.getByRole('textbox', { name: 'Message Piteser' }).fill(prompt)
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByRole('button', { name: ready, exact: true })).toBeVisible()
    const before = await state(page, app)
    const { id } = before.threads[0]!
    await fromWork(page, app, { kind: 'thread', id }, link)
    const dialog = page.getByRole('dialog', { name: title, exact: true })
    if (title === 'Review request')
      await expect(dialog.getByRole('button', { name: 'Delegate once' })).toBeVisible()
    else await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('CashMine release')
    const after = await state(page, app)
    expect(after.tasks).toEqual([])
    expect(after.approvals).toEqual(before.approvals)
    expect(after.discussions).toEqual([])
  })
}

operations(
  'Slack and Telegram commands keep a source link through Work and Activity',
  async ({ page, app }) => {
    await pair(page, app)
    for (const [name, title, width] of [
      ['Slack', 'Verify the FillX export timestamps', 1440],
      ['Telegram', 'Review the Coinbase settlement window', 390],
    ] as const) {
      await page.setViewportSize({ width, height: 860 })
      await page.goto(app.origin + '/console')
      await page.getByRole('button', { name: new RegExp(title) }).click()
      const details = page.getByRole('dialog', { name: 'Work details' })
      await expect(details).toContainText(name)
      const intake = details.getByRole('link', { name: 'Intake', exact: true })
      const receipt = await intake.getAttribute('href')
      expect(receipt).toMatch(/kind=command/)
      await intake.click()
      const selected = page.getByLabel('Selected arrival')
      await expect(selected).toContainText('Task command')
      await expect(selected).toContainText('task ' + title)
      await selected.getByLabel('Command receipt').click()
      await expect(selected).toContainText('Conversation and message IDs are hashed')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      await selected.getByRole('link', { name: 'Trace' }).click()
      const events = page.getByRole('region', { name: 'Event history' })
      await expect(events).toContainText('Task created')
      await expect(events.getByRole('link', { name: 'Source message' }).first()).toHaveAttribute(
        'href',
        receipt!,
      )
    }
  },
)

operations(
  'a checked Slack DM closes one alert without changing provider evidence or sending twice',
  async ({ page, app }) => {
    await pair(page, app)
    await page.setViewportSize({ width: 390, height: 844 })
    const commands: unknown[] = []
    page.on('request', (r) => {
      if (r.url() === app.origin + '/api/commands') commands.push(r.postDataJSON().command)
    })
    await page.goto(app.origin + '/console')
    const queue = page.getByRole('region', { name: 'Outgoing replies' })
    const dm = queue.getByRole('link', { name: /Slack DM/ }).first()
    const incoming = await dm.getAttribute('href')
    const attempt = new URL(incoming!, app.origin).searchParams.get('entry')!
    await dm.click()
    const selected = page.getByLabel('Selected arrival')
    await expect(selected).toContainText('Did yesterday’s FillX export finish?')
    const review = selected.getByRole('link', { name: 'Review delivery' })
    const link = await review.getAttribute('href')
    await review.click()
    const dialog = page.getByRole('dialog', { name: 'Review delivery' })
    await expect(dialog).toContainText('The sample export finished')
    const save = dialog.getByRole('button', { name: 'Record check' })
    await expect(save).toBeDisabled()
    await dialog.getByRole('radio', { name: 'I saw the reply' }).check()
    expect(commands).toEqual([])
    await save.click()
    await expect(dialog.getByRole('status')).toContainText('Provider confirmation is still unknown')
    expect(commands).toEqual([
      expect.objectContaining({
        type: 'delivery.assess',
        observation: 'found',
        source: 'slack',
        id: attempt,
      }),
    ])
    await dialog.getByRole('link', { name: 'View message in Intake' }).click()
    await expect(selected).toContainText('Owner saw the reply')
    await expect(selected).toContainText('1 closed')
    await expect(review).toHaveCount(0)
    await selected.getByRole('link', { name: 'Trace' }).click()
    const events = page.getByRole('region', { name: 'Event history' })
    await expect(events).toContainText('Direct reply unconfirmed')
    await expect(events).toContainText('Owner saw the reply')
    await page.goto(app.origin + '/console')
    await expect(queue).toBeVisible()
    await expect(dm).toHaveCount(0)
    await page.goto(app.origin + link)
    await expect(page.getByText(/This review changed or is unavailable/)).toBeVisible()
    await expect(dialog).toHaveCount(0)
    expect(commands).toHaveLength(1)
  },
)
