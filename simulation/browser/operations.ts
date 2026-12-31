import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { messagesApp } from '../../apps/web/server/app.ts'
import { seedOperations } from '../../apps/web/server/example.ts'
import { labels, seedJournal } from '../../demo/journal.ts'
import { seedWork } from '../../demo/work.ts'
import { scenario } from '../harness.ts'

export default scenario(
  'operations',
  async (sim) => {
    const browser = await chromium.launch()
    const origin = 'http://127.0.0.1:41739'
    const capture = process.env.PITESER_SIM_CAPTURE
    const errors: string[] = []
    try {
      for (const mobile of [false, true]) {
        const directory = join(sim.directory, mobile ? 'phone' : 'desktop')
        await seedJournal(directory, sim.now())
        seedWork(directory, sim.now())
        await seedOperations(directory)
        const app = messagesApp(directory, labels)
        const page = await browser.newPage({
          locale: 'en-US',
          timezoneId: 'UTC',
          viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 870 },
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        })
        page.setDefaultTimeout(4500)
        page.on('pageerror', (err) => errors.push(err.message))
        await page.clock.setFixedTime(sim.now())
        await page.route('**/*', async (route) => {
          const req = route.request()
          if (
            !req.url().startsWith(origin + '/') ||
            !(
              req.method() === 'GET' ||
              (req.method() === 'POST' && req.url() === origin + '/api/operations')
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
        const main = page.getByRole('main')
        async function navigate(name: string) {
          if (mobile) await main.getByRole('button', { name: 'Toggle sidebar' }).click()
          await page.getByRole('link', { name, exact: true }).click()
          await main.getByRole('heading', { name, exact: true, level: 1 }).waitFor()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
        }
        async function observe(label: string) {
          await page.evaluate(async () => {
            await document.fonts.ready
            window.scrollTo(0, 0)
          })
          const name = label + (mobile ? '-mobile' : '')
          const size = await page.evaluate(() => document.documentElement.scrollWidth)
          assert.ok(size <= page.viewportSize()!.width, name + ' overflows at ' + size)
          assert.deepEqual(errors, [])
          sim.step(name, { title: await page.title(), width: size })
          if (capture)
            await page.screenshot({
              path: join(capture, name + '.png'),
              fullPage: true,
              animations: 'disabled',
            })
        }
        await page.goto(origin + '/operations?tab=access')
        const decisions = page.getByRole('table', { name: 'Tool decisions' })
        await decisions.getByText('Approval required', { exact: true }).first().waitFor()
        await observe('simulator')
        await button('Channel').click()
        await decisions
          .getByRole('row')
          .filter({ hasText: 'aws_logs' })
          .getByText('Denied', { exact: true })
          .waitFor()
        await observe('channel-access')
        await button('Monitor').click()
        assert.equal(await decisions.getByText('Allowed', { exact: true }).count(), 0)
        await page.getByRole('tab', { name: 'Grants' }).click()
        await page.getByRole('table', { name: 'Role grants' }).waitFor()
        await observe('access')
        await navigate('Integrations')
        await main.getByRole('heading', { name: 'GitHub' }).waitFor()
        await observe('connections')
        await navigate('Tools')
        await button('Inspect github_runs').waitFor()
        await observe('tools')
        await page.getByRole('searchbox', { name: 'Search tools' }).fill('github_runs')
        await button('Inspect github_runs').click()
        await button('Run test').click()
        await page
          .getByRole('region', { name: 'Tool result' })
          .getByText('Deploy staging', { exact: true })
          .waitFor()
        await observe('test-result')
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await button('Clear search').click()
        await button('Inspect telegram_read_thread').click()
        await page.getByRole('dialog').getByText('Agent has no matching grant').waitFor()
        assert.equal(await button('Run test').count(), 0)
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await navigate('Agents')
        const agentList = main.getByRole('complementary', { name: 'Agent list' })
        const agentPanel = main.getByRole('tabpanel')
        const deployment = agentList.getByRole('tab', { name: /Deployment investigator/ })
        const workflow = agentList.getByRole('tab', { name: /Workflow reviewer/ })
        const thread = agentList.getByRole('tab', { name: /Thread summarizer/ })
        await deployment.waitFor()
        assert.equal(await agentList.getByRole('tab').count(), 8)
        assert.equal(await deployment.count(), 1)
        await agentPanel.getByRole('heading', { name: 'Work permissions' }).waitFor()
        await agentPanel.getByText(/Deployment review v1/).waitFor()
        assert.equal(await deployment.getAttribute('aria-selected'), 'true')
        const listBox = (await agentList.boundingBox())!
        const panelBox = (await agentPanel.boundingBox())!
        if (mobile) {
          assert.ok(panelBox.y >= listBox.y + listBox.height)
        } else {
          const primary = (await page.locator('aside[data-slot="sidebar"]').boundingBox())!
          assert.equal(listBox.x, primary.x + primary.width)
          assert.equal(listBox.height, primary.height)
          assert.ok(panelBox.x >= listBox.x + listBox.width)
        }
        await button('Run example').click()
        await main.getByText(/port 3000/).waitFor()
        await main.getByText('4 tool calls', { exact: true }).waitFor()
        await agentPanel
          .getByRole('region', { name: 'Recent tool calls' })
          .getByText(/CloudWatch logs/)
          .waitFor()
        await observe('investigation')
        await agentList.getByRole('tab', { name: /Exchange specialist.*Unassigned/ }).click()
        await agentPanel.getByText('This role has no project or model assigned.').waitFor()
        assert.equal(await agentPanel.getByRole('textbox').count(), 0)
        assert.equal(await agentPanel.getByRole('link', { name: 'Inspect access' }).count(), 0)
        await agentList.getByRole('tab', { name: /Design reviewer/ }).click()
        await agentPanel.getByText(/Interface review v1/).waitFor()
        await agentPanel.getByRole('link', { name: /Add sign-in to the product demo/ }).waitFor()
        await observe('agent-design')
        await deployment.click()
        await agentPanel.getByText(/port 3000/).waitFor()
        await deployment.press('ArrowDown')
        await agentPanel.getByRole('heading', { name: 'Workflow reviewer' }).waitFor()
        assert.equal(await workflow.getAttribute('aria-selected'), 'true')
        assert.equal(new URL(page.url()).searchParams.get('agent'), 'workflow')
        assert.equal(await agentPanel.getByRole('status').count(), 0)
        assert.deepEqual(await agentPanel.locator('aside summary').allTextContents(), [
          'Workflow runs',
          'Failed jobs',
          'Commit checks',
        ])
        await button('Run example').click()
        await agentPanel.getByText('2 tool calls', { exact: true }).waitFor()
        const failedJobs = agentPanel
          .getByRole('region', { name: 'GitHub' })
          .getByText('Failed jobs', { exact: true })
        await failedJobs.press('Enter')
        await agentPanel.locator('aside').getByText('github_failed_jobs', { exact: true }).waitFor()
        await agentPanel
          .locator('details[open]')
          .getByText('example/staging-api', { exact: true })
          .waitFor()
        await observe('agent-workflow')
        await thread.click()
        await agentPanel.getByRole('heading', { name: 'Thread summarizer' }).waitFor()
        assert.deepEqual(await agentPanel.locator('aside summary').allTextContents(), [
          'Read thread',
          'Search messages',
        ])
        await button('Run example').click()
        await agentPanel.getByText('1 tool call', { exact: true }).waitFor()
        await observe('agent-thread')
        await deployment.click()
        await agentPanel.getByText(/port 3000/).waitFor()
        await thread.click()
        await agentPanel.getByText('1 tool call', { exact: true }).waitFor()
        await page.reload()
        await agentPanel.getByRole('heading', { name: 'Thread summarizer' }).waitFor()
        assert.equal(await thread.getAttribute('aria-selected'), 'true')
        await agentPanel.getByRole('link', { name: 'Inspect access' }).click()
        await main.getByRole('status').getByText('Thread summarizer', { exact: true }).waitFor()
        assert.equal(await decisions.getByText('Allowed', { exact: true }).count(), 2)
        await page.goto(origin + '/operations?tab=agents&agent=design')
        const design = agentList.getByRole('tab', { name: /Design reviewer/ })
        await design.waitFor()
        assert.equal(await design.getAttribute('aria-selected'), 'true')
        await agentPanel.getByRole('link', { name: /Add sign-in to the product demo/ }).click()
        await button('Design reviewer, Joined').click()
        await page.getByRole('link', { name: 'View in Agents' }).click()
        await agentPanel.getByRole('heading', { name: 'Design reviewer' }).waitFor()
        assert.equal(new URL(page.url()).searchParams.get('agent'), 'design')
        await navigate('Activity')
        await main.getByText('aws_logs', { exact: true }).waitFor()
        await observe('activity')
        await page.getByRole('searchbox', { name: 'Filter activity' }).fill('aws_logs')
        assert.equal(await main.locator('details').count(), 1)
        await navigate('Automations')
        await page.locator('.automation-event summary').first().click()
        await main.getByText('Private report', { exact: true }).waitFor()
        await observe('automations')
        await navigate('Approvals')
        await button('Propose retry').click()
        await button('Approve').waitFor()
        await observe('approvals')
        await button('Approve').click()
        await button('Confirm retry').waitFor()
        await observe('confirm-retry')
        await button('Confirm retry').click()
        await main.getByText('Submitted', { exact: true }).waitFor()
        assert.equal(await button('Propose retry').isDisabled(), true)
        await page.getByRole('textbox', { name: 'Run ID' }).fill('1843')
        await button('Propose retry').click()
        await button('Reject').click()
        await button('Confirm rejection').click()
        await main.getByText('Rejected', { exact: true }).waitFor()
        await observe('review-history')
        await page.close()
      }
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  },
  'browser',
)
