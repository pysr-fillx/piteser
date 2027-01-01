import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { normalize } from '@piteser/slack'
import { openSlackPersonal } from '@piteser/slack/personal'
import { openSlackDm } from '@piteser/slack/direct'
import { SlackArchive } from '@piteser/slack/archive'
import { EventStore } from '../../apps/bot/src/store.ts'
import { messagesApp } from '../../apps/web/server/app.ts'
import { cookieName, Pairing } from '../../apps/web/server/pairing.ts'
import { slackTranslator } from '../../apps/web/server/slack-translation.ts'
import { identity, message as dm } from '../../demo/fixture.ts'
import manifest from '../../manifest.slack-personal.json' with { type: 'json' }
import { scenario } from '../harness.ts'

const report = [
  ':clipboard: *Health Report: 2 Issues*',
  ':red_circle: *Failed: Receipt collection*\nThe latest scan failed (RECEIPT_EXPORT_INVALID_ID) at 2026-01-01T02:21:55.589Z.',
  ':large_yellow_circle: *Warning: Processing delay*\nFour requests are still waiting for confirmation.',
].join('\n\n')

export default scenario(
  'slack-personal',
  async (sim) => {
    const origin = 'https://workspace.example'
    const pairing = new Pairing({ origin, file: join(sim.directory, 'pairing.sqlite') })
    const korean = '오늘 *새 디자인* 배포해도 될까요?'
    const english = 'Can we ship the new design today?'
    const store = new EventStore(sim.directory)
    const receipt = normalize(dm({ text: '내일 오전 10시에 회의를 시작할게요.' }), identity)
    assert.ok(typeof receipt === 'object')
    store.append(receipt)
    store.close()
    const actions = new Set<string>()
    const reader = await openSlackPersonal(
      { teamId: 'TTEST', ownerId: 'UOWNER', userToken: 'xoxp-fixture' },
      async (url, init) => {
        const args = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
        const method = new URL(url).pathname
        actions.add(method)
        const message = (text: string, seconds: number) => ({
          type: 'message',
          user: 'USAM',
          text,
          ts: sim.now() / 1000 - seconds + '.001000',
        })
        const root = { ...message(korean, 900), reply_count: 2 }
        const ready = { ...message('Ready to go', 10), thread_ts: root.ts }
        const mockups = { ...message('The mockups are finished', 250), thread_ts: root.ts }
        const next = { response_metadata: { next_cursor: 'next' } }
        switch (method) {
          case '/api/auth.test':
            return Response.json(
              { ok: true, team: 'Design studio', team_id: 'TTEST', user_id: 'UOWNER' },
              { headers: { 'x-oauth-scopes': manifest.oauth_config.scopes.user.join(',') } },
            )
          case '/api/users.list':
            return Response.json({ ok: true, members: [{ id: 'USAM', real_name: 'Sam Lee' }] })
          case '/api/users.info':
            return Response.json({
              ok: true,
              user: { id: 'USAM', real_name: 'Sam Lee', is_bot: true },
            })
          case '/api/conversations.info':
            return Response.json({ ok: true, channel: { id: 'DDM', user: 'USAM', is_im: true } })
          case '/api/conversations.list':
            return Response.json({
              ok: true,
              channels: [
                { id: 'DDM', user: 'USAM', is_im: true },
                { id: 'GTEAM', name: 'Studio team', is_mpim: true },
                { id: 'CPRIVATE', name: 'product', is_private: true },
                { id: 'CPUBLIC', name: 'general' },
                { id: 'CARCH', name: 'archive', is_archived: true },
              ],
            })
          case '/api/conversations.history': {
            if (args.get('channel') === 'DDM') {
              return Response.json({
                ok: true,
                messages: args.has('cursor')
                  ? [message('From last week', 604800)]
                  : [{ ...message('I’ll review it with <@USAM>.', 300), user: 'UOWNER' }, root],
                ...(!args.has('cursor') && next),
              })
            }
            const text = {
              GTEAM: 'Group plans',
              CPRIVATE: 'Private planning',
              CPUBLIC: report,
            }[args.get('channel')!]
            return Response.json({ ok: true, messages: [message(text ?? 'Last year', 3600)] })
          }
          case '/api/conversations.replies':
            if (args.get('inclusive') === 'true')
              return Response.json({
                ok: true,
                messages: [ready, mockups].filter((m) => m.ts === args.get('oldest')),
              })
            return Response.json({
              ok: true,
              messages: args.has('cursor') ? [ready] : [root, mockups],
              ...(!args.has('cursor') && next),
            })
          default:
            throw new Error('Unexpected method')
        }
      },
    )
    let now = sim.now()
    const sent: string[] = []
    const dmReplies = await openSlackDm(
      {
        PITESER_PAIRED_WEB: 'on',
        PITESER_SLACK_DM_REPLIES: 'on',
        SLACK_DM_USER_TOKEN: 'xoxp-writer',
      },
      reader,
      async (url, init) => {
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer xoxp-writer')
        if (new URL(url).pathname === '/api/auth.test')
          return Response.json(
            { ok: true, user_id: 'UOWNER', user: 'Taylor', team_id: 'TTEST' },
            { headers: { 'x-oauth-scopes': 'chat:write' } },
          )
        assert.equal(new URL(url).pathname, '/api/chat.postMessage')
        const args = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
        assert.equal(args.get('channel'), 'DDM')
        sent.push(args.get('text')!)
        return Response.json({
          ok: true,
          channel: 'DDM',
          ts: '1790000010.001000',
          message: { user: 'UOWNER' },
        })
      },
    )
    assert.ok(dmReplies)
    const archive = new SlackArchive(sim.directory, reader, () => now)
    const prompts: string[] = []
    const drafts: string[] = []
    const translator = slackTranslator(
      {
        PITESER_SLACK_TRANSLATION_URL: 'http://127.0.0.1:8080/v1/chat/completions',
        PITESER_SLACK_TRANSLATION_MODEL: 'local',
        PITESER_SLACK_DM_REPLIES: 'on',
        PITESER_SLACK_DM_DRAFTS: 'on',
      },
      async (_, init) => {
        assert.ok(typeof init?.body === 'string')
        const { messages, tools } = JSON.parse(init.body)
        assert.equal(tools, undefined)
        const text: string = messages[1].content
        const drafting = messages[0].content.startsWith('Draft')
        if (drafting) drafts.push(text)
        else prompts.push(text)
        const content = drafting
          ? 'I can review it this afternoon.'
          : text === receipt.text
            ? 'The meeting starts at 10 a.m. tomorrow.'
            : english
        return Response.json({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
        })
      },
    )
    const app = messagesApp(
      sim.directory,
      null,
      undefined,
      pairing,
      undefined,
      undefined,
      {
        ...reader,
        archive,
        dm: dmReplies,
      },
      translator,
    )
    const browser = await chromium.launch()
    try {
      for (const mobile of [false, true]) {
        prompts.length = 0
        drafts.length = 0
        const page = await browser.newPage({
          serviceWorkers: 'block',
          locale: 'en-US',
          timezoneId: 'UTC',
          reducedMotion: 'reduce',
          viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 850 },
        })
        page.setDefaultTimeout(5000)
        await page.clock.setFixedTime(sim.now())
        const failures: string[] = []
        page.on('pageerror', (e) => failures.push(e.message))
        await page.context().addCookies([
          {
            name: cookieName,
            value: pairing.pair(pairing.issue())!,
            url: origin,
            secure: true,
            httpOnly: true,
          },
        ])
        await page.route('**/*', async (route) => {
          const req = route.request()
          if (new URL(req.url()).origin !== origin) {
            failures.push('Unexpected external request')
            return route.abort()
          }
          const response = await app.request(req.url(), {
            method: req.method(),
            body: req.postData(),
            headers: { ...(await req.allHeaders()), 'x-forwarded-proto': 'https' },
          })
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          })
        })
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const observe = async (name: string) => {
          await page.evaluate(async () => {
            await document.fonts.ready
          })
          const label = 'slack-personal-' + name + (mobile ? '-mobile' : '')
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
            label,
          )
          assert.deepEqual(failures, [])
          sim.step(label, await page.title())
          if (process.env.PITESER_SIM_CAPTURE)
            await page.screenshot({ path: join(process.env.PITESER_SIM_CAPTURE, label + '.png') })
        }
        await page.goto(origin + '/operations?tab=connections')
        await page
          .getByRole('main')
          .getByRole('link', { name: /Slack Personal.*Open chats/ })
          .click()
        await page.getByText('Private planning').waitFor()
        await page.getByText('Group plans').waitFor()
        const alert = page.locator('.message-text').filter({ hasText: 'Health Report' })
        await alert.waitFor()
        assert.deepEqual(await alert.locator('p.message-section').allTextContents(), [
          '📋 Health Report: 2 Issues',
          '🔴 Failed: Receipt collection\nThe latest scan failed (RECEIPT_EXPORT_INVALID_ID) at 2026-01-01T02:21:55.589Z.',
          '🟡 Warning: Processing delay\nFour requests are still waiting for confirmation.',
        ])
        assert.equal(await alert.locator('strong').count(), 3)
        assert.ok(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth))
        await page.getByText('@Sam Lee', { exact: true }).waitFor()
        const translated = page.locator('.message-translation').getByText(english)
        await translated.waitFor()
        await page.getByText('새 디자인', { exact: true }).waitFor()
        assert.deepEqual(prompts, ['오늘 새 디자인 배포해도 될까요?'])
        assert.equal(await page.getByRole('button', { name: /Reply by DM to/ }).count(), 1)
        await observe('all')
        await button('Include more conversations').click()
        await page.getByText('Last year').waitFor()
        if (mobile) await button('All messages').click()
        await page.getByLabel('Find a conversation').fill('sam')
        await button('Sam Lee').click()
        await button('Load older messages').click()
        await page.getByText('From last week').waitFor()
        await observe('dm')
        await button('Refresh messages').click()
        await page.getByText('From last week').waitFor({ state: 'hidden' })
        await button('Load older messages').click()
        await page.getByText('From last week').waitFor()
        const search = page.getByLabel('Search loaded messages')
        await search.fill('디자인')
        await page.getByText('From last week').waitFor({ state: 'hidden' })
        const count = sent.length
        await button('Reply by DM to Sam Lee').click()
        const reply = page.getByRole('textbox', { name: 'Your reply' })
        assert.ok(await button('Review DM').isDisabled())
        assert.equal(drafts.length, 0)
        await observe('dm-start')
        await button('Draft with Piteser').click()
        await page.getByRole('button', { name: 'Review DM', disabled: false }).waitFor()
        assert.deepEqual(drafts, ['오늘 새 디자인 배포해도 될까요?'])
        assert.equal(await reply.inputValue(), 'I can review it this afternoon.')
        await button('Review DM').click()
        const review = page.getByRole('dialog', { name: 'Review DM' })
        await review.getByText('Taylor').waitFor()
        await review.getByText('App', { exact: true }).waitFor()
        await review.getByText('I can review it this afternoon.').waitFor()
        await observe('dm-review')
        await button('Edit draft').click()
        assert.equal(await reply.inputValue(), 'I can review it this afternoon.')
        await reply.fill('I can review it at 3 pm.')
        await observe('dm-compose')
        await button('Review DM').click()
        await review.getByText('I can review it at 3 pm.').waitFor()
        assert.equal(sent.length, count)
        await button('Send as me').click()
        await page.getByText('Sent from your Slack account.').waitFor()
        assert.deepEqual(sent.slice(count), ['I can review it at 3 pm.'])
        await button('Done').click()
        await button('2 replies').click()
        const thread = page.getByRole('dialog')
        await thread.getByText('The mockups are finished').waitFor()
        await thread.getByText(english).waitFor()
        await button('Load more replies').click()
        await thread.getByText('Ready to go').waitFor()
        await observe('thread')
        await thread.getByRole('button', { name: 'Reply by DM to Sam Lee' }).first().click()
        await reply.fill('Draft only')
        await button('Cancel').click()
        assert.equal(sent.length, count + 1)
        await page.keyboard.press('Escape')
        await thread.waitFor({ state: 'hidden' })
        await button('Saved history').click()
        await observe('before-backfill')
        await button('Start backfill').click()
        await button('Pause').waitFor()
        for (let i = 0; i < 10; i++) {
          now += 4000
          await archive.step()
        }
        await button('Refresh saved history').click()
        await page.getByText('9 messages · 5 of 5 conversations').waitFor()
        await page.getByText('From last week').waitFor()
        await page.getByText('Last year').waitFor()
        await alert.getByText('🔴 Failed:').waitFor()
        await translated.waitFor()
        await observe('saved')
        await button('Reply by DM to Sam Lee').first().click()
        await reply.fill('Cancel this review')
        await button('Review DM').click()
        await review.getByText('Cancel this review').waitFor()
        await review.getByText('Replies in this DM thread.').waitFor()
        await page.keyboard.press('Escape')
        await review.waitFor({ state: 'hidden' })
        assert.equal(sent.length, count + 1)
        const saved = page.getByLabel('Search saved history')
        await saved.fill('Ready to go')
        await page.getByText('From last week').waitFor({ state: 'hidden' })
        await page.getByText('Ready to go').waitFor()
        await button('Open thread').click()
        await thread.getByText('The mockups are finished').waitFor()
        await thread.getByText(english).waitFor()
        assert.equal(prompts.length, 1, 'Live, saved and thread views reuse translations')
        await observe('saved-thread')
        await page.keyboard.press('Escape')
        await thread.waitFor({ state: 'hidden' })
        await button('Pause').click()
        await button('Resume').click()
        await button('Pause').click()
        await button('Remove saved history').click()
        await button('Delete from host').click()
        await button('Start backfill').waitFor()
        assert.equal(archive.status().messages, 0)
        assert(!page.url().includes('Ready'))
        assert(!page.url().includes('DDM'))
        assert.equal(
          await page.getByRole('button', { name: /send|create work|ask agent/i }).count(),
          0,
        )
        await page.goto(origin + '/?source=slack')
        const meeting = 'The meeting starts at 10 a.m. tomorrow.'
        await page.getByText(meeting).waitFor()
        await page.getByText(receipt.text).click()
        await thread.getByText(meeting).waitFor()
        await thread.getByText(receipt.text).waitFor()
        await observe('journal-detail')
        await page.keyboard.press('Escape')
        await thread.waitFor({ state: 'hidden' })
        assert.equal(prompts.length, 2)
        assert.equal(drafts.length, 1)
        await page.goto(origin + '/?source=all')
        await page.getByText(meeting).waitFor()
        await observe('journal-all')
        await page.close()
      }
      assert.deepEqual([...actions].sort(), [
        '/api/auth.test',
        '/api/conversations.history',
        '/api/conversations.info',
        '/api/conversations.list',
        '/api/conversations.replies',
        '/api/users.info',
        '/api/users.list',
      ])
    } finally {
      await browser.close()
      archive.close()
      pairing.close()
    }
  },
  'browser',
)
