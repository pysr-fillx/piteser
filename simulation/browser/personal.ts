import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { messagesApp } from '../../apps/web/server/app.ts'
import { samplePersonal } from '../../demo/personal.ts'
import { labels, seedJournal } from '../../demo/journal.ts'
import { scenario } from '../harness.ts'

export default scenario(
  'personal',
  async (sim) => {
    const browser = await chromium.launch()
    const origin = 'http://127.0.0.1:41739'
    const capture = process.env.PITESER_SIM_CAPTURE
    try {
      await seedJournal(sim.directory, sim.now())
      for (const mobile of [false, true]) {
        const client = samplePersonal(sim.now())
        const app = messagesApp(sim.directory, labels, undefined, undefined, client)
        const page = await browser.newPage({
          locale: 'en-US',
          timezoneId: 'UTC',
          serviceWorkers: 'block',
          reducedMotion: 'reduce',
          viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 870 },
        })
        page.setDefaultTimeout(5000)
        const failures: string[] = []
        const actions: string[] = []
        try {
          page.on('pageerror', (e) => failures.push(e.message))
          await page.route('**/*', async (route) => {
            const req = route.request()
            if (!req.url().startsWith(origin + '/')) {
              failures.push('Unexpected external request')
              await route.abort()
              return
            }
            if (req.method() === 'POST') actions.push(new URL(req.url()).pathname)
            const result = await app.request(req.url(), {
              method: req.method(),
              headers: req.headers(),
              body: req.postData(),
            })
            await route.fulfill({
              status: result.status,
              headers: Object.fromEntries(result.headers),
              body: Buffer.from(await result.arrayBuffer()),
            })
          })
          const main = page.getByRole('main')
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          async function observe(label: string) {
            await page.evaluate(async () => {
              await document.fonts.ready
            })
            const name = 'personal-' + label + (mobile ? '-mobile' : '')
            const width = await page.evaluate(() => document.documentElement.scrollWidth)
            assert.ok(width <= page.viewportSize()!.width, name + ' overflow')
            assert.deepEqual(failures, [])
            sim.step(name, { title: await page.title(), width })
            if (capture) await page.screenshot({ path: join(capture, name + '.png') })
          }
          await page.goto(origin + '/operations?tab=connections')
          await main.getByRole('link', { name: /Telegram Personal.*Open chats/ }).click()
          const studio = page.getByRole('button', { name: /Design studio/ })
          await studio.waitFor()
          await observe('chats')
          await studio.click()
          await button('Approve chat').waitFor()
          assert(!actions.length)
          await observe('locked')
          await button('Approve chat').click()
          await main.getByText('See you in the studio at three.').waitFor()
          await observe('conversation')
          await page.goto(origin + '/?source=all')
          const row = main.getByRole('button', {
            name: /See you in the studio at three.*Telegram Personal/,
          })
          await row.waitFor()
          await main.locator('.row-source').nth(33).waitFor()
          assert.equal(
            await main.locator('.row-source').filter({ hasText: 'Telegram Personal' }).count(),
            4,
          )
          await observe('inbox')
          const search = main
            .getByRole('searchbox')
            .or(main.getByRole('textbox', { name: 'Search events' }))
          await search.fill('print proofs')
          await row.waitFor({ state: 'hidden' })
          await main.getByRole('button', { name: /print proofs.*Telegram Personal/ }).click()
          await button('Ask agent').click()
          const panel = page.getByRole('dialog')
          await button('claudeo').click()
          await panel.getByRole('textbox', { name: 'Instructions' }).fill('When will we meet?')
          await panel.getByRole('checkbox', { name: /See you in the studio/ }).check()
          assert(await button('Ask privately').isDisabled())
          const permission = panel.getByRole('checkbox', { name: /Use these sample messages/ })
          await permission.check()
          await button('Ask privately').click()
          await panel
            .getByRole('status')
            .getByText(/latest selected message.*three/)
            .waitFor()
          assert(!(await permission.isChecked()))
          await observe('agent')
          await button('cod').click()
          await panel
            .getByRole('textbox', { name: 'Instructions' })
            .fill('Confirm the time and offer to bring both print samples.')
          await permission.check()
          await button('Create draft').click()
          await panel.getByText('I’ll see you at three with both print samples.').waitFor()
          assert(!actions.some((a) => a.endsWith('/decide')))
          await observe('agent-review')
          await button('Back to draft').click()
          await panel.waitFor({ state: 'hidden' })
          const input = page.getByRole('textbox', { name: 'Message' })
          assert.equal(await input.inputValue(), 'I’ll see you at three with both print samples.')
          await page.getByRole('button', { name: 'Reply to Julian Park' }).click()
          await input.fill('I’ll bring the print samples.')
          await button('Review').click()
          await page.getByRole('dialog').getByText('I’ll bring the print samples.').waitFor()
          assert.equal(actions.filter((a) => a.endsWith('/decide')).length, 1)
          await observe('review')
          await button('Back to draft').click()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
          assert.equal(await input.inputValue(), 'I’ll bring the print samples.')
          await input.fill('I’ll bring both sets of prints.')
          await button('Review').click()
          await button('Simulate send').click()
          await main.getByText('I’ll bring both sets of prints.').waitFor()
          await button('Revoke access').click()
          await main.getByText('I’ll bring both sets of prints.').waitFor({ state: 'hidden' })
          await studio.click()
          await button('Approve chat').waitFor()
          if (mobile) await button('Back to chats').click()
          await button('Revoke all access').click()
          await button('Revoke all chats').click()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
          await studio.waitFor()
          assert(!page.url().includes('402'))
          assert.doesNotMatch(
            await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
            /prints|studio|Julian/,
          )
          assert.deepEqual(failures, [])
        } finally {
          await page.close()
          await client.close()
        }
      }
    } finally {
      await browser.close()
    }
  },
  'browser',
)
