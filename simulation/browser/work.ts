import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { discussionCommand } from '@piteser/core/discussion'
import { runCommand, type RunCommand, type WorkRun } from '@piteser/core/runs'
import { workDetail } from '../../apps/web/work-contract.ts'
import { messagesApp } from '../../apps/web/server/app.ts'
import { labels, seedJournal } from '../../demo/journal.ts'
import { seedWork } from '../../demo/work.ts'
import { scenario } from '../harness.ts'

export default scenario(
  'work',
  async (sim) => {
    const browser = await chromium.launch()
    const origin = 'http://127.0.0.1:41739'
    const capture = process.env.PITESER_SIM_CAPTURE
    try {
      for (const mobile of [false, true]) {
        const directory = join(sim.directory, mobile ? 'mobile' : 'desktop')
        await seedJournal(directory, sim.now())
        seedWork(directory, sim.now())
        const app = messagesApp(directory, labels)
        const page = await browser.newPage({
          locale: 'en-US',
          timezoneId: 'UTC',
          viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 880 },
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        })
        page.setDefaultTimeout(3600)
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        await page.clock.setFixedTime(sim.now())
        await page.route('**/*', async (route) => {
          const req = route.request()
          if (
            !req.url().startsWith(origin + '/') ||
            !(
              req.method() === 'GET' ||
              (req.method() === 'POST' &&
                [
                  '/api/work',
                  '/api/requests',
                  '/api/participation',
                  '/api/discussion',
                  '/api/intake',
                ].some((path) => req.url() === origin + path))
            )
          ) {
            errors.push('Unexpected request ' + req.method())
            return route.abort()
          }
          const res = await app.request(req.url(), {
            method: req.method(),
            headers: req.headers(),
            body: req.postData(),
          })
          await route.fulfill({
            status: res.status,
            headers: Object.fromEntries(res.headers),
            body: Buffer.from(await res.arrayBuffer()),
          })
        })
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const title = (name: string) => page.getByRole('heading', { name, exact: true })
        const field = (name: string) => page.getByRole('textbox', { name, exact: true })
        const sidebar = page.getByRole('complementary', { name: 'Work navigation' })
        const views = page.getByRole('navigation', { name: 'Work views' })
        const rows = sidebar.locator('.work-row')
        async function checkSidebar() {
          const main = (await page.locator('aside[data-slot=sidebar]').boundingBox())!
          const side = (await sidebar.boundingBox())!
          const detail = (await page.getByRole('region', { name: 'Work details' }).boundingBox())!
          assert.equal(side.x, main.x + main.width)
          assert.equal(side.y, main.y)
          assert.equal(side.height, main.height)
          assert.ok(detail.x >= side.x + side.width)
          assert.equal(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
          assert.equal(await sidebar.getByRole('navigation', { name: 'Work views' }).count(), 1)
        }
        async function observe(name: string) {
          await page.evaluate(async () => {
            await document.fonts.ready
          })
          const label = name + (mobile ? '-mobile' : '')
          const width = await page.evaluate(() => document.documentElement.scrollWidth)
          if (capture)
            await page.screenshot({
              path: join(capture, label + '.png'),
              fullPage: true,
              animations: 'disabled',
            })
          assert.ok(width <= page.viewportSize()!.width, label + ' overflow')
          assert.deepEqual(errors, [])
          sim.step(label, {
            width,
            dashboard: await page.locator('main').innerText(),
            dialogs: await page.getByRole('dialog').allInnerTexts(),
          })
        }
        await page.goto(origin + '/work')
        const first = page.getByText('Review the onboarding flow', { exact: true })
        await first.first().waitFor()
        if (mobile) {
          await observe('work-list')
          await button('Work views, All work').click()
          await page.getByRole('dialog', { name: 'Work views' }).waitFor()
          await observe('work-views')
        } else {
          await title('Review the onboarding flow').waitFor()
          await checkSidebar()
          await button('Toggle sidebar').click()
          await checkSidebar()
          await observe('work-collapsed')
          await button('Toggle sidebar').click()
          await page.setViewportSize({ width: 800, height: 920 })
          await checkSidebar()
          await observe('work-tablet')
          await page.setViewportSize({ width: 1360, height: 880 })
        }
        await views.getByRole('button', { name: 'Waiting 2' }).click()
        await rows.filter({ hasText: 'Confirm staging readiness' }).waitFor()
        assert.equal(await rows.count(), 2)
        const search = sidebar.getByRole('searchbox', { name: 'Search work' })
        await search.fill('trial')
        await rows.filter({ hasText: 'Check trial conversion' }).waitFor()
        assert.equal(await rows.count(), 1)
        await rows.first().click()
        await title('Check trial conversion').waitFor()
        if (mobile) await button('Back to work').click()
        assert.equal(await search.inputValue(), 'trial')
        await button('Clear search').click()
        await rows.filter({ hasText: 'Confirm staging readiness' }).waitFor()
        if (mobile) await button('Work views, Waiting').click()
        await views.getByRole('button', { name: 'All work 9' }).click()
        await rows.filter({ hasText: 'Review the onboarding flow' }).click()
        await title('Review the onboarding flow').waitFor()
        await observe('work')
        const tabs = page.getByRole('group', { name: 'Work sections' })
        assert.equal(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
        await button('Discussion 0').click()
        await page.getByText('No messages yet').waitFor()
        assert.equal(await button('Ask agents').count(), 0)
        const composer = field('Discussion message')
        await composer.fill('@de')
        await button('Mention Design reviewer').click()
        assert.equal(await composer.inputValue(), '@design ')
        await composer.pressSequentially('The back button is missing on mobile.')
        assert.equal(await composer.inputValue(), '@design The back button is missing on mobile.')
        await button('Message type, Note').click()
        await page.getByRole('menuitemradio', { name: 'Blocker' }).click()
        await page.getByRole('menu').waitFor({ state: 'hidden' })
        await observe('work-compose')
        await button('Post').click()
        await button('Discussion 1').waitFor()
        const entries = page.locator('.work-entry')
        await entries.first().getByText('@design', { exact: true }).waitFor()
        await button('Reply').click()
        await button('Cancel reply').waitFor()
        await composer.fill('I’ll check the mobile layout.')
        await button('Message type, Note').click()
        await page.getByRole('menuitemradio', { name: 'Commitment' }).click()
        await button('Post').click()
        await button('Discussion 2').waitFor()
        await entries
          .last()
          .getByRole('button', { name: /You · @design/ })
          .click()
        assert.equal(await entries.first().evaluate((el) => document.activeElement === el), true)
        await entries.first().getByRole('button', { name: 'Resolve' }).click()
        await entries.first().getByText('Blocker · Resolved').waitFor()
        await button('Reopen topic').click()
        await page.getByText('2 open topics').click()
        await observe('work-discussion')
        await button('Runs 0').click()
        await page.getByText(/Runs are off for this revision/).waitFor()
        assert.equal(await button('New run').count(), 0)
        await observe('work-runs-off')

        // Script the paired host at the browser boundary. The sample itself
        // cannot launch a process, even after an explicit owner approval.
        const itemUrl = origin + '/api/work/9'
        const runUrl = origin + '/api/runs'
        const discussUrl = origin + '/api/discussion'
        let rounds = 0
        const proposal = 'Check the back button after opening a nested screen.'
        const commands: RunCommand[] = []
        const items: WorkRun[] = []
        let automatic = false
        await page.route(itemUrl, async (route) => {
          const res = await app.request(itemUrl, { headers: route.request().headers() })
          const detail = workDetail.parse(await res.json())
          const design = detail.agents.find((a) => a.id === 'design')!
          design.local = false
          design.model = design.history[0]!.model = 'gpt-6-luna'
          detail.discussion.enabled = true
          detail.discussion.allSilent = rounds === 1
          if (rounds === 2)
            detail.discussion.messages.push({
              id: 3,
              workId: 9,
              workVersion: detail.item.version,
              at: sim.now(),
              agentId: 'design',
              model: design.model,
              kind: 'proposal',
              text: proposal,
              mentions: [],
              replyTo: detail.discussion.messages[0]!.id,
              resolvedAt: null,
            })
          await route.fulfill({
            json: {
              ...detail,
              runs: {
                enabled: true,
                automatic,
                destination: automatic ? { repository: 'acme/shop', baseBranch: 'main' } : null,
                baseCommit: 'a'.repeat(40),
                model: 'gpt-6.3-astra',
                items,
              },
            },
          })
        })
        await page.route(discussUrl, async (route) => {
          const cmd = discussionCommand.parse(route.request().postDataJSON())
          assert.equal(cmd.action, 'discuss')
          assert.equal(cmd.id, 9)
          rounds++
          await route.fulfill({ json: { id: cmd.id } })
        })
        await page.route(runUrl, async (route) => {
          const cmd = runCommand.parse(route.request().postDataJSON())
          commands.push(cmd)
          if (cmd.action === 'start') {
            assert.equal(cmd.expectedBase, 'a'.repeat(40))
            assert.equal(cmd.expectedModel, 'gpt-6.3-astra')
            items.push({
              id: 1,
              workId: cmd.id,
              workVersion: cmd.version,
              agentId: cmd.agentId,
              model: cmd.expectedModel,
              checks: null,
              pullRequest: null,
              task: cmd.task,
              status: 'running',
              createdAt: sim.now(),
              startedAt: sim.now(),
              finishedAt: null,
              baseCommit: 'a'.repeat(40),
              worktree: 'run-abc123/checkout',
              summary: null,
              files: [],
            })
          } else if (items[0]) items[0].status = 'cancelled'
          await route.fulfill({ json: { id: cmd.id } })
        })
        await button('Refresh work').click()
        await button('New run').waitFor()
        await button('Discussion 2').click()
        await button('Ask agents').click()
        await page.getByText(/chose to stay silent/).waitFor()
        await button('Ask agents').click()
        await button('Discussion 3').waitFor()
        await entries
          .last()
          .getByText(/gpt-6-luna/)
          .waitFor()
        await entries.last().getByText(proposal).waitFor()
        assert.equal(commands.length, 0)
        await entries.last().getByRole('button', { name: 'Review run' }).click()
        await page.getByText('a'.repeat(40), { exact: true }).waitFor()
        await page.getByText('Decision model · gpt-6-luna', { exact: true }).waitFor()
        await page
          .getByText('Run model · gpt-6.3-astra · xhigh reasoning', { exact: true })
          .waitFor()
        assert.equal(await field('Run task').inputValue(), proposal)
        assert.equal(await page.getByLabel('Joined agent').inputValue(), 'design')
        const task = 'Review the mobile layout and document the back button issue.'
        await field('Run task').fill(task)
        await observe('work-run-review')
        assert.equal(commands.length, 0)
        await button('Approve and start').click()
        await button('Cancel run #1').waitFor()
        assert.deepEqual(
          commands.map(({ action }) => action),
          ['start'],
        )
        assert.equal(items[0]?.agentId, 'design')
        assert.equal(items[0]?.task, task)
        assert.equal(await button('New run').count(), 0)
        await page.getByText('run-abc123/checkout').click()
        await observe('work-running')
        await button('Cancel run #1').click()
        await button('Cancel run').click()
        await button('New run').waitFor()
        assert.deepEqual(
          commands.map(({ action }) => action),
          ['start', 'cancel'],
        )
        automatic = true
        const automated = items[0]!
        automated.status = 'running'
        automated.checks = [{ status: 'retry', feedback: 'Include the back button.' }]
        await button('Refresh work').click()
        await page.getByText('Automatic · Attempt 2 of 3').waitFor()
        await page.getByText('gpt-6.3-astra · xhigh', { exact: true }).waitFor()
        assert.equal(await button('New run').count(), 0)
        await page.getByText('Draft PR · acme/shop → main').waitFor()
        await observe('work-automatic')
        automated.status = 'succeeded'
        automated.finishedAt = sim.now()
        automated.pullRequest = {
          repository: 'acme/shop',
          baseBranch: 'main',
          branch: 'piteser/work-9-v1',
          commit: 'b'.repeat(40),
          number: 42,
        }
        automated.checks.push({ status: 'passed', evidence: ['Back navigation verified.'] })
        await button('Refresh work').click()
        await page.getByText('Automatic · All criteria verified').waitFor()
        const link = page.getByRole('link', { name: 'acme/shop #42' })
        assert.equal(await link.getAttribute('href'), 'https://github.com/acme/shop/pull/42')
        const details = page.locator('.work-run-details')
        if (!(await details.evaluate((el) => el.hasAttribute('open'))))
          await details.locator('summary').click()
        await page.getByText('1. Back navigation verified.').waitFor()
        assert.equal(commands.length, 2)
        await page.unroute(itemUrl)
        await page.unroute(runUrl)
        await page.unroute(discussUrl)
        await button('Agents 1').click()
        await button('Design reviewer, Joined').waitFor()
        await button('Deployment investigator, Passed').waitFor()
        await button('QA reviewer, Watching').waitFor()
        await observe('work-agents')
        await button('QA reviewer, Watching').click()
        await page.getByText('Evidence check v1 · Local rules').waitFor()
        await observe('work-decisions')
        await page.getByText('Same decision on 6 earlier reviews').click()
        await page.getByText(/v1 · Created from slack request/).waitFor()
        await button('Pause participation').click()
        await button('QA reviewer, Paused').click()
        await button('Resume participation').click()
        await button('QA reviewer, Watching').waitFor()
        await button('Sources 5').click()
        await observe('work-sources')
        await button('History 7').click()
        await observe('work-history')
        await button('Requests 3').click()
        await button('Complete').click()
        await field('Result').fill(
          'Reviewed the welcome screen and sent the design team two navigation fixes.',
        )
        await field('Evidence').fill(
          'Desktop and phone walkthroughs both reproduced the missing back button.',
        )
        await observe('work-complete')
        await button('Complete work').click()
        await button('Reopen').waitFor()
        await page.getByText('2 pending', { exact: true }).waitFor()
        await observe('work-completed')
        const ira = page.locator('.work-request').filter({ hasText: 'Ira Patel' })
        await ira.getByRole('button', { name: /Request \d+, Pending/ }).click()
        await page.getByRole('menuitemradio', { name: 'Fulfilled' }).click()
        await page.getByText('1 pending', { exact: true }).waitFor()
        if (mobile) await button('Back to work').click()
        await button('Follow-up 2').click()
        await page.locator('.work-row').filter({ hasText: 'Review the onboarding flow' }).click()
        await button('Reopen').click()
        await button('Work status, Open').waitFor()
        if (mobile) await button('Back to work').click()
        await button('Follow-up 1').waitFor()
        await page.goto(origin + '/?source=manual')
        const receipt = page.getByText('Capture feedback from the team review.', { exact: true })
        await receipt.click()
        await button('Create work').waitFor()
        await observe('work-ingestion')
        await button('Create work').click()
        await field('Title').fill('Collect team feedback')
        await field('Completion criteria').fill('Include the design and engineering teams.')
        await observe('work-create')
        await page.locator('.work-form').getByRole('button', { name: 'Create work' }).click()
        await title('Collect team feedback').waitFor()
        await button('Agents 1').click()
        await button('QA reviewer, Watching').waitFor()
        await button('Link evidence').click()
        await page
          .getByRole('searchbox', { name: 'Find an event' })
          .fill('Weekly planning reminder')
        await page
          .locator('.work-options button')
          .filter({ hasText: 'Weekly planning reminder' })
          .click()
        assert.equal(await page.getByLabel('Link as').inputValue(), 'evidence')
        await observe('work-link')
        await page.locator('.work-form').getByRole('button', { name: 'Link source' }).click()
        await button('QA reviewer, Joined').waitFor()
        await button('Agents 2').waitFor()
        await button('Sources 2').click()
        await button('Requests 1').waitFor()
        await page.locator('.work-origin').filter({ hasText: 'Capture feedback' }).click()
        await page
          .locator('.event-work')
          .getByText(/Collect team feedback/)
          .waitFor()
        await button('Link to work').click()
        await page.getByRole('searchbox', { name: 'Find work' }).fill('sign-in')
        await page.locator('.work-options button').filter({ hasText: 'Add sign-in' }).click()
        await page.locator('.work-form').getByRole('button', { name: 'Link to work' }).click()
        await title('Add sign-in to the product demo').waitFor()
        await button('Requests 2').waitFor()
        await observe('work-linked')
        if (mobile) {
          await button('Back to work').click()
          await button('Work views, All work').click()
        }
        await views.getByRole('button', { name: 'All requests 14' }).click()
        const proposed = 'Try shorter navigation labels on mobile'
        await rows.filter({ hasText: proposed }).waitFor()
        if (mobile) await observe('request-list')
        await button('Unassigned 1').click()
        await sidebar.getByRole('searchbox', { name: 'Search requests' }).fill('still wrap')
        await rows.filter({ hasText: proposed }).click()
        await title(proposed).waitFor()
        await button('Request status, Proposed').waitFor()
        await observe('requests')
        await button('Edit').click()
        await field('Expected response').fill('Share the final screenshot.')
        await button('Save changes').click()
        await page.getByText('Share the final screenshot.', { exact: true }).waitFor()
        await button('Accept').click()
        await button('Request status, Accepted').waitFor()
        async function assign(label: string, target: string) {
          await button(label).click()
          await page.getByRole('searchbox', { name: 'Find work' }).fill(target)
          await page.locator('.work-options button').filter({ hasText: target }).click()
          await page.getByRole('dialog').getByRole('button', { name: label }).click()
          await page.locator('.request-assignment').getByText(target, { exact: false }).waitFor()
        }
        await assign('Assign to work', 'Review the onboarding flow')
        await button('Mark fulfilled').click()
        await button('Request status, Fulfilled').waitFor()
        await assign('Move request', 'Add sign-in to the product demo')
        await page.getByText('Moved from W-9 to W-8').waitFor()
        await button('Request status, Fulfilled').waitFor()
        await page.locator('.request-body summary').last().click()
        await observe('request-moved')
        await button('Unassign').click()
        await button('Unassign request').click()
        await page.getByText('Unassigned from W-8').waitFor()
        assert.equal(await page.locator('.request-body .work-code').first().innerText(), 'R-12')
        await button('Create work').click()
        await field('Completion criteria').fill('Confirm that each label fits.')
        await page.getByRole('dialog').getByRole('button', { name: 'Create work' }).click()
        await button('Requests 1').waitFor()
        await page.locator('.work-origin').filter({ hasText: 'R-12' }).click()
        await button('Request status, Fulfilled').waitFor()
        await page.getByText('Assigned to W-11').waitFor()
        await page.locator('.request-body .work-origin').click()
        await page
          .locator('.event-work')
          .getByText(/R-12 · Try shorter/)
          .waitFor()
        await page.getByRole('dialog').getByRole('button', { name: 'New request' }).click()
        await field('Description').fill('Compare two variants with design.')
        await button('Create request').click()
        await title('Compare two variants with design.').waitFor()
        await button('Decline').click()
        await button('Request status, Declined').waitFor()
        await button('New request').click()
        await field('Description').fill('Draft an internal update.')
        await button('Create request').click()
        await title('Draft an internal update.').waitFor()
        await button('Request status, Proposed').waitFor()
        await observe('request-manual')
        if (mobile) {
          await button('Back to requests').click()
          await button('Work views, All requests').click()
        }
        await button('Intake').click()
        await button('Set up intake').click()
        await button('New policy').click()
        await page.getByRole('combobox', { name: 'Project', exact: true }).fill('Checkout')
        await field('What deserves attention?').fill(
          'Review explicit requests for checkout changes.',
        )
        await page.getByLabel('Share event text with the intake model').check()
        await observe('intake-new-policy')
        await button('Save paused').click()
        await button('Enable').click()
        await button('Enable policy').click()
        await button('Pause').waitFor()
        await button('Close').click()
        const entry = await app.request(origin + '/api/events', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-piteser': 'messages' },
          body: JSON.stringify({
            source: 'manual',
            id: 'a2f03e92-2be5-4ed3-bd01-5f94bf793830',
            text: 'Check the mobile checkout flow.',
          }),
        })
        assert.equal(entry.status, 204)
        await button('Refresh intake').click()
        await page.getByText('Check the mobile checkout flow.', { exact: true }).waitFor()
        await observe('intake-decisions')
        await button('Original event').click()
        await page.getByRole('dialog', { name: 'Decision sources' }).waitFor()
        await page.getByText('Open details').click()
        await page.getByRole('dialog', { name: 'Event details' }).waitFor()
        await button('Close').click()
        await button('Close').click()
        await button('Useful').click()
        await page.getByText('Nothing needs review.').waitFor()
        if (mobile) await button('Work views, Needs review').click()
        await button('All decisions').click()
        await page.getByText(/Marked useful/).waitFor()
        await page.getByRole('button', { name: /^Open R-/ }).click()
        await title('Check the mobile checkout flow.').waitFor()
        await button('Request status, Proposed').waitFor()
        await page.getByText('Intake · Checkout').waitFor()
        await button('Create work').click()
        assert.equal(await field('Project').inputValue(), 'Checkout')
        await button('Cancel').click()
        assert.deepEqual(errors, [])
        await page.close()
      }
    } finally {
      await browser.close()
    }
  },
  'browser',
)
