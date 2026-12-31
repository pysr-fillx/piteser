import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createIngestor } from '@piteser/core'
import { receiver } from '@piteser/slack'
import { EventStore } from '../../apps/bot/src/store.ts'
import { messagesApp } from '../../apps/web/server/app.ts'
import { identity, message, mention } from '../../demo/fixture.ts'
import { labels, seedJournal } from '../../demo/journal.ts'
import { scenario } from '../harness.ts'

export default scenario(
  'messages',
  async (sim) => {
    const browser = await chromium.launch()
    const origin = 'http://127.0.0.1:41739'
    const errors: string[] = []
    const capture = process.env.PITESER_SIM_CAPTURE
    const shots = join(sim.directory, 'samples')
    const real = messagesApp(sim.directory)
    const sample = messagesApp(shots, labels)
    let app = real
    let offline = false
    let store: EventStore | undefined
    try {
      const page = await browser.newPage({
        locale: 'en-US',
        timezoneId: 'UTC',
        viewport: { width: 1440, height: 1024 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      })
      page.setDefaultTimeout(5000)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript(() => {
        let seq = 0
        let copied = ''
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async writeText(text: string) {
              copied = text
            },
            async readText() {
              return copied
            },
          },
        })
        Object.defineProperty(crypto, 'randomUUID', {
          value: () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'),
        })
        document.addEventListener('securitypolicyviolation', (event) => {
          console.error(
            'Blocked resource',
            event.effectiveDirective,
            event.blockedURI,
            event.sourceFile,
            event.lineNumber,
            event.columnNumber,
          )
        })
      })
      page.on('console', (message) => {
        if (message.text().startsWith('Blocked resource')) errors.push(message.text())
      })
      await page.route('**/*', async (route) => {
        const req = route.request()
        const localEvent =
          (req.method() === 'POST' && req.url() === origin + '/api/events') ||
          (req.method() === 'DELETE' && req.url().startsWith(origin + '/api/timers/'))
        if (!req.url().startsWith(origin + '/') || (req.method() !== 'GET' && !localEvent)) {
          errors.push('Unexpected request ' + req.method())
          return route.abort()
        }
        if (offline && req.url().includes('/api/'))
          return route.fulfill({ status: 503, body: 'Offline' })
        const response = await app.request(req.url(), {
          method: req.method(),
          headers: req.headers(),
          body: req.postData(),
        })
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        })
      })
      await page.clock.install({ time: sim.now() - 10000 })
      await page.clock.pauseAt(sim.now())
      async function advance(ms: number) {
        await sim.advance(ms)
        await page.clock.runFor(ms)
      }
      async function chooseMenu(name: RegExp, option: string) {
        await page.getByRole('button', { name }).click()
        await advance(64)
        await page.getByRole('menuitemradio', { name: option, exact: true }).click()
        await advance(64)
        await page.getByRole('menu').waitFor({ state: 'hidden' })
      }
      async function observe(name: string) {
        await page.evaluate(async () => {
          await document.fonts.ready
        })
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
          name,
        )
        assert.deepEqual(
          await page
            .locator('.chat-workspace .messages-panel, .rooms, .chat-scroll, .chat-rows')
            .evaluateAll((elements) =>
              elements
                .filter((el) => el.scrollWidth > el.clientWidth + 1)
                .map((el) => el.className),
            ),
          [],
          name + ' clips chat content',
        )
        sim.step(name, await page.locator('main').innerText())
        if (capture) await page.screenshot({ path: join(capture, name + '.png'), fullPage: true })
      }
      await page.goto(origin)
      await page.getByText('Waiting for the event journal.').waitFor()
      await page.getByRole('heading', { name: 'Slack', exact: true }).waitFor()
      await observe('waiting')
      store = new EventStore(sim.directory)
      const sink = createIngestor(store.append)
      const receive = receiver(identity, sink.ingest)
      let acks = 0
      const deliver = (body: unknown) =>
        receive({
          type: 'events_api',
          body,
          async ack() {
            acks++
          },
        })
      const text = sim.choose(['Build ready for review', 'Release notes for Friday'])
      const longFile = 'Plan-' + 'spring'.repeat(38) + '.pdf'
      const dm = message({
        text,
        files: [{ id: 'FABC', mode: 'hosted', user: 'UOWNER', name: longFile }],
      })
      await deliver(dm)
      await deliver(dm)
      await deliver(message({ user: 'UOTHER' }, { event_id: 'EvOther' }))
      await advance(5000)
      const slackBar = page.getByRole('complementary', { name: 'Slack conversations' })
      const messageRows = page.locator('.message-row')
      await slackBar.getByTitle(text).waitFor()
      await messageRows.getByText(text).waitFor()
      assert.equal(await page.locator('.message-row').count(), 1)
      await messageRows.getByText(text).click()
      await page.getByRole('dialog').getByText(longFile).waitFor()
      await observe('detail')
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      const endpoint = 'GET /org/teams/by/:workspace/:uid/review-history'
      const formatted = [
        '<@UBOT> :tada: *Release accepted.* See <#CTEST|updates> &amp; <https://example.org/?a=1&amp;b=2|notes>.',
        '',
        '*What changed*',
        '• Added `' + endpoint + '`.',
        '• Based on `7e183ad`; _ready_ for ~another~ review.',
        '&gt; Keep `*this* :tada:` literal.',
        '```\n*raw* &lt;@UBOT&gt; :wave:\n  • not a list\n```',
        ':thumbsup::skin-tone-4: :+1: :female-technologist::skin-tone-3: :warning: :Team_Custom: :constructor:',
        '3. Check &lt;b&gt; &amp;lt; &lt;@UBOT&gt; and api_key_name.',
        '4. <custom://example|Plain text> and *unfinished',
      ].join('\n')
      await deliver({
        ...mention,
        event: {
          ...mention.event,
          user: 'UREVIEW',
          user_profile: { display_name: 'Avery Park', name: 'avery' },
          text: formatted,
        },
      })
      await advance(5000)
      await slackBar.getByTitle('@Piteser 🎉 Release accepted. See #updates & notes.').waitFor()
      const preview = messageRows.locator('.snippet').first()
      await preview.getByText('@Piteser', { exact: true }).waitFor()
      assert.equal(await preview.locator('.tag').first().getAttribute('title'), 'UBOT')
      assert.equal(await preview.locator('a, ul, pre').count(), 0)
      assert.equal(await preview.locator('strong').first().textContent(), 'Release accepted.')
      assert.match(await preview.innerText(), /🎉 Release accepted/)
      assert.equal(acks, 4)
      assert.deepEqual(await page.locator('.message-row .slack-context').allTextContents(), [
        '#CTEST',
        'Direct message',
      ])
      await observe('receipts')
      await preview.click()
      const body = page.getByRole('dialog').locator('.message-text')
      await body.waitFor()
      assert.match(await page.locator('.sender-line').innerText(), /Avery Park @avery/)
      assert.deepEqual(await body.locator('strong').allTextContents(), [
        'Release accepted.',
        'What changed',
      ])
      assert.deepEqual(await body.locator('.tag').allTextContents(), ['@Piteser', '#updates'])
      assert.deepEqual(await body.locator('ul li code').allTextContents(), [endpoint, '7e183ad'])
      assert.equal(await body.locator('em').textContent(), 'ready')
      assert.equal(await body.locator('s').textContent(), 'another')
      assert.equal(await body.locator('blockquote code').textContent(), '*this* :tada:')
      assert.equal(
        await body.locator('pre code').textContent(),
        '*raw* <@UBOT> :wave:\n  • not a list',
      )
      assert.match(await body.innerText(), /👍🏽 👍 👩🏼‍💻 ⚠️ :Team_Custom: :constructor:/)
      assert.equal(await body.locator('.message-section').count(), 0)
      assert.equal(await body.locator('ol li').first().getAttribute('value'), '3')
      assert.match(await body.innerText(), /Check <b> &lt; <@UBOT> and api_key_name/)
      assert.match(await body.innerText(), /Plain text and \*unfinished/)
      assert.equal(await body.locator('b, img, button').count(), 0)
      const link = body.getByRole('link')
      assert.equal(await link.textContent(), 'notes')
      assert.equal(await link.getAttribute('href'), 'https://example.org/?a=1&b=2')
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
      await observe('slack-details')
      await page.setViewportSize({ width: 320, height: 780 })
      await page.locator('.source-layout .slack-sidebar').waitFor({ state: 'detached' })
      assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await observe('slack-details-mobile')
      await page.getByRole('button', { name: 'Copy text' }).click()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), formatted)
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.setViewportSize({ width: 1440, height: 1024 })
      await slackBar.waitFor()
      offline = true
      await advance(5000)
      await page.getByRole('alert').waitFor()
      assert.equal(await page.locator('.message-row').count(), 2)
      offline = false
      await page.getByRole('button', { name: 'Try again' }).click()
      await page.getByRole('alert').waitFor({ state: 'hidden' })
      await chooseMenu(/Auto-refresh/, 'Paused')
      await deliver(message({ text: 'Manual refresh only <@WOTHER>' }, { event_id: 'EvLater' }))
      await advance(6000)
      assert.equal(await page.locator('.message-row').count(), 2)
      await page.getByRole('button', { name: 'Refresh now' }).click()
      await messageRows.getByText('Manual refresh only').waitFor()
      await messageRows.getByText('@WOTHER', { exact: true }).waitFor()
      await chooseMenu(/Auto-refresh/, 'Every 5 seconds')
      await seedJournal(shots, sim.now())
      app = sample
      // Chromium follows HTTP redirects outside the original route handler.
      // Check the real redirect in-process and intercept its target as a new navigation.
      const entry = await sample.request(origin + '/')
      assert.equal(entry.status, 302)
      const location = entry.headers.get('location')
      assert.equal(location, '/?source=all')
      await page.goto(origin + location)
      await page.getByText('Sample data').waitFor()
      assert.equal(new URL(page.url()).searchParams.get('source'), 'all')
      const toggle = page.getByRole('button', { name: 'Toggle sidebar' })
      const navigation = page.getByRole('navigation', { name: 'Workspace' })
      const select = async (name: string) => {
        await navigation
          .getByRole('link', { name: name === 'Telegram' ? 'Telegram Bot' : name, exact: true })
          .click()
        await advance(64)
        await page.getByRole('heading', { name, exact: true }).waitFor()
      }
      assert.equal(await page.locator('header').count(), 0)
      assert.equal(await page.getByRole('heading', { name: 'All' }).count(), 1)
      const ingestion = navigation.getByRole('button', { name: 'Ingestion' })
      const links = navigation.getByRole('list', { name: 'Ingestion sources' }).getByRole('link')
      const providers = navigation
        .locator('[data-sidebar=footer]')
        .getByRole('link', { name: 'Providers' })
      assert.equal(await providers.getAttribute('href'), '/providers')
      const atBottom = () =>
        providers.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom <= 12)
      assert.ok(await atBottom())
      assert.deepEqual(await links.allTextContents(), [
        'All',
        'Slack',
        'Slack Personal',
        'Telegram Bot',
        'Telegram Personal',
        'GitHub',
        'AWS',
        'Notion',
        'Timer',
        'Manual',
      ])
      assert.equal(
        await navigation.locator('[data-sidebar=content]').getByRole('button').count(),
        1,
      )
      assert.deepEqual(await navigation.locator('[aria-current=page]').allTextContents(), ['All'])
      assert.equal((await links.first().boundingBox())?.height, 28)
      await ingestion.click()
      assert.equal(await links.count(), 0)
      await ingestion.click()
      const sources = page.locator('.row-source')
      await sources.nth(29).waitFor()
      assert.deepEqual((await sources.allTextContents()).slice(0, 8), [
        'Slack',
        'Slack',
        'Telegram',
        'Manual',
        'Slack',
        'Telegram',
        'Timer',
        'Slack',
      ])
      assert.deepEqual(await navigation.locator('[aria-current=page]').allTextContents(), ['All'])
      assert.equal(await page.locator('textarea').count(), 0)
      await observe('all')
      await select('Providers')
      await page.getByText('Available', { exact: true }).nth(1).waitFor()
      assert.deepEqual(await navigation.locator('[aria-current=page]').allTextContents(), [
        'Providers',
      ])
      assert.equal(new URL(page.url()).pathname, '/providers')
      assert.equal(await page.title(), 'Providers · Piteser')
      assert.equal(await page.locator('input, textarea').count(), 0)
      const picker = page.getByRole('tablist', { name: 'Providers' })
      const details = page.getByRole('tabpanel')
      const codex = picker.getByRole('tab', { name: /Codex/ })
      const eopay = picker.getByRole('tab', { name: /pool\.eopay\.xyz/ })
      assert.equal(await picker.getByRole('tab').count(), 2)
      assert.equal(await codex.getAttribute('aria-selected'), 'true')
      assert.equal(await details.count(), 1)
      const listBox = (await picker.boundingBox())!
      const detailBox = (await details.boundingBox())!
      const providerBar = page.getByRole('complementary', { name: 'Provider list' })
      const barBox = (await providerBar.boundingBox())!
      const sidebarBox = (await page.locator('aside[data-slot=sidebar]').boundingBox())!
      assert.equal(barBox.x, sidebarBox.x + sidebarBox.width)
      assert.equal(barBox.y, 0)
      assert.equal(barBox.height, sidebarBox.height)
      assert.ok(await picker.evaluate((element) => !!element.closest('aside')))
      assert.ok(detailBox.x >= listBox.x + listBox.width)
      await page.getByText('codex login status', { exact: true }).waitFor()
      await observe('providers')
      await details.getByRole('button', { name: 'Copy codex login status' }).click()
      await details.getByText('Copied', { exact: true }).waitFor({ state: 'attached' })
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'codex login status')
      await codex.press('ArrowDown')
      await advance(64)
      await details.getByText('claudeo auth status --json', { exact: true }).waitFor()
      assert.equal(await eopay.getAttribute('aria-selected'), 'true')
      assert.equal(new URL(page.url()).searchParams.get('provider'), 'eopay')
      const refresh = page.getByRole('button', { name: 'Refresh provider status' })
      offline = true
      await refresh.click()
      await page.getByRole('alert').filter({ hasText: 'Couldn’t check' }).waitFor()
      assert.equal(await page.getByText('Available', { exact: true }).count(), 0)
      offline = false
      await refresh.click()
      await page.getByText('Available', { exact: true }).nth(1).waitFor()
      await page.reload()
      await page.getByText('Simulated statuses.', { exact: false }).waitFor()
      assert.equal(await eopay.getAttribute('aria-selected'), 'true')
      await details.getByText('https://pool.eopay.xyz').waitFor()
      await observe('providers-pool')
      await select('All')
      await page.getByText('Weekly planning reminder').click()
      await page.getByRole('dialog').getByText('Scheduled for').waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await chooseMenu(/Event type/, 'Manual events')
      await sources.nth(4).waitFor({ state: 'hidden' })
      await page.getByText('Capture feedback from the team review.').waitFor()
      assert.deepEqual(await sources.allTextContents(), Array(4).fill('Manual'))
      await page.reload()
      await page.getByRole('button', { name: /Event type, Manual events/ }).waitFor()
      assert.equal(new URL(page.url()).searchParams.get('source'), 'all')
      await chooseMenu(/Event type/, 'All events')
      await sources.nth(29).waitFor()
      await page.getByRole('button', { name: 'Load more' }).click()
      await sources.nth(59).waitFor()
      await chooseMenu(/Event type/, 'Pull requests')
      await page.getByText(/studio\/web · PR #42 · merged/).waitFor()
      assert.deepEqual(await sources.allTextContents(), ['GitHub'])
      await chooseMenu(/Event type/, 'Notion pages')
      await messageRows.getByText('Research notes').waitFor()
      assert.deepEqual(await sources.allTextContents(), ['Notion'])
      await select('Notion')
      const roots = page.getByRole('complementary', { name: 'Notion pages and databases' })
      const notionRows = page.locator('[aria-label="Notion events"] .activity-row')
      await notionRows.nth(2).waitFor()
      await observe('notion')
      await roots.getByRole('button', { name: 'Launch tasks' }).click()
      await page.getByRole('heading', { name: 'Launch tasks' }).waitFor()
      assert.equal(await notionRows.count(), 2)
      await chooseMenu(/Notion view/, 'Database entries')
      await page.getByRole('searchbox').fill('captions')
      await advance(250)
      await notionRows.nth(1).waitFor({ state: 'hidden' })
      await notionRows.getByText('Prepare the mobile walkthrough').click()
      const notionDrawer = page.getByRole('dialog', { name: 'Notion event' })
      await notionDrawer.getByText(/☐ Add captions/).waitFor()
      await notionDrawer.getByText('Milestones', { exact: true }).waitFor()
      assert.equal(await notionDrawer.getByRole('link').count(), 0)
      await observe('notion-details')
      await page.keyboard.press('Escape')
      await notionDrawer.waitFor({ state: 'hidden' })
      await select('GitHub')
      const repos = page.getByRole('complementary', { name: 'GitHub repositories' })
      const gitRows = page.locator('[aria-label="GitHub events"] .activity-row')
      await gitRows.nth(10).waitFor()
      const northwind = repos.getByRole('list', { name: 'Northwind' })
      const studio = repos.getByRole('list', { name: 'studio' })
      assert.deepEqual(await northwind.getByRole('button').allTextContents(), ['web'])
      assert.deepEqual(await studio.getByRole('button').allTextContents(), ['services', 'web'])
      await observe('github')
      await northwind.getByRole('button', { name: 'Northwind/web' }).click()
      await page.getByText('No GitHub activity yet').waitFor()
      assert.equal(new URL(page.url()).searchParams.get('repo'), 'Northwind/web')
      await repos.getByRole('button', { name: 'All repositories' }).click()
      await gitRows.nth(10).waitFor()
      assert.equal(new URL(page.url()).searchParams.has('repo'), false)
      await repos.getByText('Northwind', { exact: true }).click()
      await northwind.waitFor({ state: 'hidden' })
      await studio.getByRole('button', { name: 'studio/web' }).click()
      await page.getByRole('heading', { name: 'studio/web' }).waitFor()
      await gitRows.nth(7).waitFor()
      assert.equal(await repos.locator('[aria-current]').getAttribute('aria-label'), 'studio/web')
      assert.equal(await northwind.isVisible(), false)
      await chooseMenu(/GitHub view/, 'Pull requests')
      await gitRows.getByText('Keep search filters across page reloads').waitFor()
      await page.reload()
      await gitRows.getByText('Keep search filters across page reloads').waitFor()
      assert.equal(await gitRows.count(), 1)
      assert.equal(new URL(page.url()).searchParams.get('repo'), 'studio/web')
      await gitRows.first().click()
      const drawer = page.getByRole('dialog', { name: 'GitHub event' })
      await drawer.getByText('save-filters', { exact: true }).waitFor()
      await drawer.getByText('merged', { exact: true }).waitFor()
      assert.equal(await drawer.getByRole('link').count(), 0)
      await observe('github-details')
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'hidden' })
      await chooseMenu(/GitHub view/, 'Timeline')
      await gitRows.nth(7).waitFor()
      assert.equal(await gitRows.count(), 8)
      const gitSearch = page.getByRole('searchbox')
      await gitSearch.fill('a731fe8')
      await advance(250)
      await gitRows.nth(5).waitFor({ state: 'hidden' })
      await gitRows.nth(4).waitFor()
      await observe('github-search')
      await select('AWS')
      const accounts = page.getByRole('complementary', { name: 'AWS accounts and regions' })
      const awsRows = page.locator('[aria-label="AWS events"] .activity-row')
      await awsRows.nth(3).waitFor()
      await page.getByText(/1 denied/).click()
      await page.getByText(/CloudTrail Insights · demo/).waitFor()
      await observe('aws')
      await accounts.getByRole('button', { name: '123456789012@us-east-1' }).click()
      await chooseMenu(/AWS view/, 'Sessions')
      await awsRows.getByText('StartSession').waitFor()
      await awsRows.nth(1).waitFor({ state: 'hidden' })
      assert.equal(new URL(page.url()).searchParams.get('target'), '123456789012@us-east-1')
      await awsRows.first().click()
      const awsDrawer = page.getByRole('dialog', { name: 'AWS event' })
      await awsDrawer.getByText('i-demo-worker', { exact: true }).waitFor()
      await observe('aws-details')
      await page.keyboard.press('Escape')
      await awsDrawer.waitFor({ state: 'hidden' })
      await select('Telegram')
      assert.deepEqual(await navigation.locator('[aria-current=page]').allTextContents(), [
        'Telegram Bot',
      ])
      await page.locator('.message-row').nth(4).waitFor()
      assert.equal(await page.locator('.message-row').count(), 5)
      assert.equal(await page.locator('.file-count').count(), 2)
      const telegramBar = page.getByRole('complementary', { name: 'Telegram conversations' })
      const planning = telegramBar.getByRole('button', { name: /Planning/ })
      await planning.waitFor()
      assert.deepEqual(await telegramBar.boundingBox(), barBox)
      assert.equal(await telegramBar.getByRole('listitem').count(), 2)
      assert.equal(await planning.locator('.telegram-name > span').innerText(), 'Piteser')
      assert.ok((await planning.boundingBox())!.height <= 52)
      await observe('telegram')
      const telegramPost = messageRows.first()
      assert.equal(await telegramPost.locator('strong em').textContent(), 'review')
      assert.doesNotMatch(await telegramPost.innerText(), /Friday/)
      await telegramPost.click()
      await body.waitFor()
      assert.match(await page.locator('.sender-line').innerText(), /Alex Morgan @alex_morgan/)
      assert.equal(await body.locator('strong').textContent(), 'Mobile review')
      assert.equal(await body.locator('.tag').textContent(), '@ira_patel')
      assert.equal(await body.locator('li code').textContent(), '/settings/profile')
      assert.equal(await body.getByRole('link').getAttribute('href'), 'https://example.org/notes')
      assert.doesNotMatch(await body.innerText(), /Friday/)
      await observe('telegram-details')
      await body.getByRole('button', { name: 'Reveal spoiler' }).click()
      assert.match(await body.innerText(), /Launch date: Friday/)
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      const group = async (name: 'Day' | 'Content' | 'Conversation') => {
        const picker = page.getByRole('group', { name: 'Group by' })
        await picker.getByRole('button', { name, exact: true }).click()
        await advance(64)
        await picker.getByRole('button', { name, pressed: true }).waitFor()
      }
      const category = async (name: string) => {
        const picker = page.getByRole('group', { name: 'Content type' })
        await picker.getByRole('button', { name: new RegExp('^' + name) }).click()
        await advance(64)
        await page.locator('.message-row').first().waitFor()
      }
      const days = page.locator('.messages-panel .date-divider')
      assert.deepEqual(await days.allTextContents(), ['Today', 'Yesterday', 'Sat, Dec 26, 2026'])
      await planning.click()
      await messageRows.nth(1).waitFor()
      assert.deepEqual(await days.allTextContents(), ['Yesterday', 'Sat, Dec 26, 2026'])
      assert.equal(await planning.getAttribute('aria-current'), 'true')
      await group('Content')
      await category('Photos')
      const counters = page.getByRole('group', { name: 'Content type' }).locator('button span')
      assert.deepEqual(await counters.allTextContents(), ['2', '1', '1', '0'])
      await telegramBar.getByRole('button', { name: 'All Telegram' }).click()
      await messageRows.getByText('photo.jpg', { exact: true }).waitFor()
      assert.deepEqual(await counters.allTextContents(), ['5', '3', '1', '1'])
      await group('Content')
      await category('Photos')
      assert.equal(await page.locator('.message-row').count(), 1)
      await page.getByText('photo.jpg', { exact: true }).click()
      await page
        .getByRole('dialog')
        .getByText(/image\/jpeg/)
        .waitFor()
      assert.equal(await body.locator('strong').textContent(), 'workshop room')
      assert.equal(await body.locator('u').textContent(), 'Thursday')
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await category('Messages')
      assert.equal(await page.locator('.message-row').count(), 3)
      await category('Documents')
      await page.getByText('Usability-notes.pdf', { exact: true }).waitFor()
      await page.reload()
      await page.getByText('Usability-notes.pdf', { exact: true }).waitFor()
      assert.equal(new URL(page.url()).searchParams.get('content'), 'documents')
      await observe('telegram-content')
      const rooms = page.getByRole('region', { name: 'Conversations', exact: true })
      const history = page.locator('.chat-scroll')
      await group('Conversation')
      await history.getByText('Usability-notes.pdf').waitFor()
      assert.equal(await rooms.getByRole('button').count(), 2)
      assert.equal(await history.locator('article').count(), 3)
      await rooms.getByRole('button', { name: /Planning/ }).click()
      await history.getByText('photo.jpg').waitFor()
      assert.equal(await history.locator('article').count(), 2)
      await observe('telegram-topic')
      // A time filter can match another chat without matching this topic.
      await chooseMenu(/Time range/, 'Last hour')
      await history.getByText('No matching messages').waitFor()
      assert.equal(await planning.getAttribute('aria-current'), 'true')
      assert.equal(await history.locator('article').count(), 0)
      await history.getByRole('button', { name: 'Clear filters' }).click()
      await advance(64)
      await history.getByText('photo.jpg').waitFor()
      await page.getByRole('button', { name: 'Refresh now' }).click()
      await advance(64)
      await history.getByText('photo.jpg').waitFor()
      await group('Day')
      await messageRows.nth(1).waitFor()
      assert.equal(await messageRows.count(), 2)
      assert.equal(await planning.getAttribute('aria-current'), 'true')
      await select('Manual')
      assert.equal(await page.getByRole('group', { name: 'Group by' }).count(), 0)
      const input = page.getByRole('textbox', { name: 'Manual event text' })
      await input.fill('Check <@UBOT> &amp; release')
      offline = true
      await input.press('Enter')
      await page.getByRole('alert').filter({ hasText: 'Couldn’t save' }).waitFor()
      assert.equal(await input.inputValue(), 'Check <@UBOT> &amp; release')
      offline = false
      await page.getByRole('button', { name: 'Submit event' }).click()
      await page.getByText('Event saved.').waitFor()
      await page.locator('.snippet').filter({ hasText: 'Check <@UBOT> &amp; release' }).waitFor()
      await observe('manual')
      await page.reload()
      await page.locator('.snippet').filter({ hasText: 'Check <@UBOT> &amp; release' }).waitFor()
      await select('Timer')
      const timerBar = page.getByRole('complementary', { name: 'Timer list' })
      const schedule = page.getByRole('list', { name: 'Pending timers' })
      const reminder = 'Check in after the design review'
      await schedule.getByText(reminder).waitFor()
      assert.deepEqual(await timerBar.boundingBox(), barBox)
      const timer = page.getByRole('textbox', { name: 'Timer event text' })
      await timer.fill('Review planning notes')
      await page.getByRole('spinbutton').fill('3')
      await page.getByRole('button', { name: 'Start timer' }).click()
      const cancel = page.getByRole('button', { name: /Cancel timer: Review planning notes/ })
      await cancel.waitFor()
      const upcoming = timerBar.getByRole('region', { name: 'Up next' })
      assert.deepEqual(await upcoming.locator('strong').allTextContents(), [
        'Review planning notes',
        reminder,
      ])
      await observe('timer')
      await timer.fill('Keep my draft')
      await timerBar.getByRole('button', { name: 'Completed' }).click()
      await messageRows.nth(3).waitFor()
      assert.equal(await timer.count(), 0)
      assert.equal(await schedule.count(), 0)
      await timerBar.getByRole('button', { name: /Scheduled 2/ }).click()
      assert.equal(await messageRows.count(), 0)
      assert.equal(await timer.inputValue(), 'Keep my draft')
      await upcoming.getByText('Review planning notes').click()
      await page.getByRole('heading', { name: 'Scheduled timer', exact: true }).waitFor()
      await observe('timer-details')
      await page.getByRole('button', { name: 'Cancel timer', exact: true }).click()
      await timerBar.getByRole('button', { name: /Scheduled 1/ }).waitFor()
      await schedule.getByText(reminder).waitFor()
      await cancel.waitFor({ state: 'hidden' })
      assert.equal(await timer.inputValue(), 'Keep my draft')
      await timerBar.getByRole('button', { name: 'All timers' }).click()
      await messageRows.nth(3).waitFor()
      await select('Slack')
      await page.reload()
      await page.getByRole('heading', { name: 'Slack', exact: true }).waitFor()
      await page.locator('.message-row').nth(29).waitFor()
      await slackBar.getByRole('button', { name: /#design/ }).waitFor()
      const slackBox = (await slackBar.boundingBox())!
      assert.equal(slackBox.x, barBox.x)
      assert.equal(slackBox.height, barBox.height)
      const channels = slackBar.getByRole('list', { name: 'Channels' })
      const direct = slackBar.getByRole('list', { name: 'Direct messages' })
      assert.equal(await channels.getByRole('listitem').count(), 4)
      assert.equal(await direct.getByRole('listitem').count(), 1)
      assert.ok((await channels.getByRole('button').first().boundingBox())!.height <= 32)
      const channelToggle = slackBar.getByText('Channels', { exact: true })
      await channelToggle.click()
      await channels.waitFor({ state: 'hidden' })
      await direct.waitFor()
      await channelToggle.click()
      await channels.waitFor()
      await observe('messages')
      await slackBar.getByRole('button', { name: /#design/ }).click()
      await page.getByRole('heading', { name: '#design', exact: true }).waitFor()
      await messageRows.nth(29).waitFor()
      assert.equal(await messageRows.locator('.dm').count(), 0)
      await group('Content')
      await category('Messages')
      assert.equal(await messageRows.locator('.file-label').count(), 0)
      await slackBar.getByRole('button', { name: 'All Slack' }).click()
      await page.getByRole('heading', { name: 'Slack', exact: true }).waitFor()
      await page.locator('.message-row').nth(29).waitFor()
      await group('Content')
      await category('Photos')
      assert.equal(await page.locator('.message-row').count(), 11)
      await category('Documents')
      assert.equal(await page.locator('.message-row').count(), 30)
      await page.getByRole('button', { name: 'Load more' }).click()
      await page.locator('.message-row').nth(32).waitFor()
      await group('Conversation')
      const replies = history.getByRole('button', { name: '2 replies' })
      await replies.waitFor()
      assert.equal(await rooms.getByRole('button').count(), 5)
      await observe('slack-conversations')
      await replies.click()
      await history.locator('article').nth(2).waitFor()
      assert.equal(await history.locator('article').count(), 3)
      assert.match(await history.locator('article').first().innerText(), /onboarding flow together/)
      const reply = history.locator('article').last()
      assert.equal(await reply.locator('strong').last().textContent(), 'onboarding mockups')
      assert.deepEqual(await reply.locator('.message-list .tag').allTextContents(), [
        '@Ira Patel',
        '#design',
      ])
      await observe('slack-thread')
      // A newer DM reorders the list without taking the reader out of a thread.
      const incoming = new EventStore(shots)
      try {
        const receive = receiver(identity, createIngestor(incoming.append).ingest)
        await receive({
          type: 'events_api',
          body: message(
            { text: 'The review starts in ten minutes.', ts: (sim.now() / 1000).toFixed(6) },
            { event_id: 'EvReorder' },
          ),
          async ack() {},
        })
      } finally {
        incoming.close()
      }
      await advance(5000)
      await slackBar.getByTitle('The review starts in ten minutes.').waitFor()
      assert.equal(await history.locator('article').count(), 3)
      await page.getByRole('heading', { name: 'Thread · #design' }).waitFor()
      await history.getByText('Onboarding-mockups.png').click()
      await page
        .getByRole('dialog')
        .getByText(/image\/png/)
        .waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: 'Back to conversation', exact: true }).click()
      await replies.waitFor()
      await rooms.getByRole('button', { name: /Alex Morgan/ }).click()
      await history.getByRole('button', { name: 'Load older messages' }).click()
      await history.locator('article').nth(59).waitFor()
      await group('Day')
      await page.locator('.message-row').nth(29).waitFor()
      assert.deepEqual(await days.allTextContents(), ['Today'])
      await page.setViewportSize({ width: 768, height: 896 })
      await advance(80)
      await observe('slack-tablet')
      await page.setViewportSize({ width: 1440, height: 1024 })
      await advance(80)
      await toggle.click()
      await page.locator('[data-collapsible="icon"]').waitFor()
      assert.equal(await links.count(), 0)
      assert.equal(await providers.isVisible(), true)
      assert.ok(await atBottom())
      await chooseMenu(/Message type/, 'Direct messages')
      await page.locator('.message-row[data-kind=dm]').nth(29).waitFor()
      await page.reload()
      await page.locator('[data-collapsible="icon"]').waitFor()
      await page.getByRole('button', { name: /Message type, Direct messages/ }).waitFor()
      await page.locator('.message-row[data-kind=dm]').nth(29).waitFor()
      assert.ok((await page.locator('.chat-rows .avatar').count()) < 30)
      await observe('collapsed')
      await page.keyboard.press('Control+b')
      await page.locator('aside[data-state=expanded]').waitFor()
      assert.deepEqual(await navigation.locator('[aria-current=page]').allTextContents(), ['Slack'])
      await page.setViewportSize({ width: 390, height: 844 })
      await advance(80)
      await navigation.waitFor({ state: 'hidden' })
      await toggle.click()
      await navigation.waitFor()
      await observe('sidebar')
      await select('Manual')
      await page.locator('.snippet').filter({ hasText: 'Check <@UBOT> &amp; release' }).waitFor()
      await observe('manual-mobile')
      await toggle.click()
      await select('Slack')
      await navigation.waitFor({ state: 'hidden' })
      await page.locator('.message-row .mention').first().waitFor()
      await observe('mobile')
      await page.getByRole('button', { name: 'All Slack' }).click()
      await slackBar.getByRole('button', { name: /#product/ }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: '#product', exact: true }).click()
      await slackBar.getByRole('button', { name: 'All Slack' }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await group('Conversation')
      await rooms.getByRole('button', { name: /#design/ }).click()
      await replies.click()
      await history.getByText('Onboarding-mockups.png').waitFor()
      await observe('thread-mobile')
      await page.getByRole('button', { name: 'Back to conversation', exact: true }).click()
      await page.getByRole('button', { name: 'Back to conversations' }).click()
      await rooms.waitFor()
      await group('Day')
      await chooseMenu(/Time range/, 'Last hour')
      await page.getByRole('button', { name: /Time range, Last hour/ }).waitFor()
      await page.locator('.message-row').nth(29).waitFor()
      await page.setViewportSize({ width: 320, height: 720 })
      await observe('compact')
      await toggle.click()
      await select('All')
      await sources.nth(29).waitFor()
      assert.deepEqual((await sources.allTextContents()).slice(0, 2), ['Slack', 'Manual'])
      await observe('all-mobile')
      await toggle.click()
      await select('Slack')
      await page.locator('.message-row').nth(29).waitFor()
      await chooseMenu(/Time range/, 'Last hour')
      await page.setViewportSize({ width: 390, height: 844 })
      const search = page.getByRole('searchbox')
      await search.waitFor()
      await page.getByRole('button', { name: 'Load more' }).click()
      await page.locator('.message-row').nth(30).waitFor()
      await search.fill('project brief')
      await advance(250)
      await page
        .locator('.message-row')
        .filter({ hasText: 'onboarding mockups' })
        .first()
        .waitFor({ state: 'hidden' })
      await page.locator('.message-row').first().waitFor()
      assert.ok(
        (await page.locator('.snippet').allTextContents()).every((t) =>
          t.includes('project brief'),
        ),
      )
      await chooseMenu(/Message type/, 'Mentions')
      assert.equal(new URL(page.url()).searchParams.get('range'), '1h')
      await page.getByText('No matching messages').waitFor()
      await page.getByRole('button', { name: 'Clear filters' }).click()
      await page.locator('.message-row').first().waitFor()
      await chooseMenu(/Message type/, 'With files')
      await page.locator('.message-row').nth(29).locator('.file-count').waitFor()
      assert.equal(await page.locator('.file-count').count(), 30)
      await toggle.click()
      await page.getByRole('button', { name: 'Use dark theme' }).click()
      await page.getByRole('button', { name: 'Use light theme' }).waitFor()
      await advance(64)
      await page.keyboard.press('Escape')
      await advance(64)
      await navigation.waitFor({ state: 'hidden' })
      await observe('files')
      await page.setViewportSize({ width: 320, height: 720 })
      await toggle.click()
      await select('Telegram')
      await page.getByRole('button', { name: 'All Telegram' }).click()
      await planning.click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await messageRows.nth(1).waitFor()
      assert.equal(await messageRows.count(), 2)
      await page.getByRole('button', { name: 'Planning', exact: true }).click()
      await telegramBar.getByRole('button', { name: 'All Telegram' }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await group('Content')
      await category('Documents')
      await observe('content-mobile')
      await group('Conversation')
      await observe('telegram-list-mobile')
      await rooms.getByRole('button', { name: /^Piteser/ }).click()
      await history.getByText('Usability-notes.pdf').waitFor()
      assert.equal(await history.locator('strong em').textContent(), 'review')
      assert.equal(await history.locator('.chat-text a, .chat-text button').count(), 0)
      await observe('telegram-mobile')
      await history.locator('strong em').click()
      await body.waitFor()
      assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await observe('telegram-details-mobile')
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await toggle.click()
      await select('GitHub')
      await page.getByRole('button', { name: 'All repositories' }).click()
      await northwind.waitFor()
      await observe('github-repositories-mobile')
      await studio.getByRole('button', { name: 'studio/services' }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await gitRows.getByText('Retry interrupted imports').waitFor()
      assert.equal(new URL(page.url()).searchParams.get('repo'), 'studio/services')
      assert.equal(await gitRows.count(), 3)
      await observe('github-mobile')
      await toggle.click()
      await select('AWS')
      await page.getByRole('button', { name: 'All accounts' }).click()
      await accounts.getByRole('button', { name: '123456789012@us-east-1' }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await awsRows.getByText('StartSession').waitFor()
      await observe('aws-mobile')
      await toggle.click()
      await select('Notion')
      await page.getByRole('button', { name: 'All Notion' }).click()
      await roots.getByRole('button', { name: 'Research notes' }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await notionRows.getByText('Research notes').waitFor()
      assert.equal(await notionRows.count(), 1)
      await observe('notion-mobile')
      await toggle.click()
      await select('Timer')
      await page.getByRole('button', { name: 'All timers' }).click()
      await upcoming.getByText(reminder).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: 'Cancel timer', exact: true }).waitFor()
      await observe('timer-mobile')
      // Fire the selected reminder while its detail is open on a phone.
      await sim.advance(30 * 60_000)
      const queue = new EventStore(shots)
      try {
        queue.fireDueTimers()
      } finally {
        queue.close()
      }
      await page.clock.fastForward(30 * 60_000)
      await page.getByText('No scheduled timers').waitFor()
      await page.getByRole('button', { name: 'Scheduled', exact: true }).click()
      await timerBar.getByRole('button', { name: 'Completed' }).click()
      await messageRows.getByText(reminder).waitFor()
      assert.equal(await messageRows.count(), 5)
      await observe('timer-history-mobile')
      await toggle.click()
      assert.ok(await atBottom())
      await select('Providers')
      await navigation.waitFor({ state: 'hidden' })
      await eopay.click()
      await advance(64)
      await page.getByText('claudeo auth status --json', { exact: true }).waitFor()
      await page.getByText('Available', { exact: true }).nth(1).waitFor()
      const mobileList = (await picker.boundingBox())!
      assert.ok((await details.boundingBox())!.y >= mobileList.y + mobileList.height)
      await observe('providers-mobile')
      await page.goto(origin + '/messages?kind=mention')
      await page.getByRole('button', { name: /Message type, Mentions/ }).waitFor()
      await page.locator('.message-row .mention').nth(29).waitFor()
      assert.equal(new URL(page.url()).pathname, '/')
      assert.deepEqual(errors, [])
    } finally {
      store?.close()
      await browser.close()
    }
  },
  'browser',
)
