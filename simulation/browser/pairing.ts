import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { projectTeams } from '@piteser/core/participation'
import { messagesApp } from '../../apps/web/server/app.ts'
import { Pairing, pairingSettings } from '../../apps/web/server/pairing.ts'
import { scenario } from '../harness.ts'

export default scenario(
  'pairing',
  async (sim) => {
    const origin = 'https://workspace.example'
    const owner = new Pairing(pairingSettings(sim.directory, { PITESER_PUBLIC_ORIGIN: origin }))
    const projects = projectTeams.parse([
      {
        project: 'Trading',
        focus: 'Exchange connections',
        agents: ['engineer', 'exchange', 'investigator'],
        model: 'team-model',
        models: { exchange: 'specialist-model' },
      },
    ])
    const app = messagesApp(sim.directory, null, undefined, owner, undefined, {
      models: { projects },
      discussionEnabled: true,
      refresh: () => assert.fail('Viewing profiles should not start reviews'),
    })
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({
        serviceWorkers: 'block',
        timezoneId: 'UTC',
        locale: 'en-US',
        reducedMotion: 'reduce',
      })
      page.setDefaultTimeout(5000)
      await page.clock.install({ time: sim.now() - 10000 })
      await page.clock.pauseAt(sim.now())
      const unexpected: string[] = []
      await page.route('**/*', async (route) => {
        const req = route.request()
        if (new URL(req.url()).origin !== origin) {
          unexpected.push(req.method())
          return route.abort()
        }
        const response = await app.request(req.url(), {
          method: req.method(),
          headers: { ...(await req.allHeaders()), 'x-forwarded-proto': 'https' },
          body: req.postData(),
        })
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        })
      })
      await page.goto(origin)
      const heading = page.getByRole('heading', { name: 'Pair this device' })
      await heading.waitFor()
      if (process.env.PITESER_SIM_CAPTURE)
        await page.screenshot({ path: join(process.env.PITESER_SIM_CAPTURE, 'pair.png') })
      assert.equal(await page.getByRole('navigation').count(), 0)
      sim.step('unpaired', await heading.innerText())
      await page.getByLabel('Pairing code').fill(owner.issue())
      await page.getByRole('button', { name: 'Pair device' }).click()
      await page.getByText('Waiting for the event journal.').waitFor()
      await page.reload()
      const nav = page.getByRole('navigation', { name: 'Workspace' })
      await nav.waitFor()
      sim.step('paired', await nav.innerText())
      await nav.getByRole('link', { name: 'Agents' }).click()
      const directory = page.getByRole('complementary', { name: 'Agent list' })
      await directory.getByRole('tab', { name: /Exchange specialist.*1 project/ }).click()
      assert.equal(await directory.getByRole('tab').count(), 6)
      const profile = page.getByRole('tabpanel')
      await profile.getByText('Exchange connections', { exact: true }).waitFor()
      await profile.getByText(/specialist-model/).waitFor()
      await profile.getByText(/Can contribute to discussions/).waitFor()
      assert.equal(await profile.getByRole('textbox').count(), 0)
      if (process.env.PITESER_SIM_CAPTURE)
        await page.screenshot({ path: join(process.env.PITESER_SIM_CAPTURE, 'agent-exchange.png') })
      sim.step('paired directory', await directory.innerText())
      await directory.getByRole('tab', { name: /Deployment investigator/ }).click()
      await profile.getByText(/Direct investigations are unavailable/).waitFor()
      assert.equal(await profile.getByRole('textbox').count(), 0)
      await nav.getByRole('button', { name: 'Sign out' }).click()
      await heading.waitFor()
      assert.equal(await nav.count(), 0)
      sim.step('signed out', await heading.innerText())
      assert.deepEqual(unexpected, [])
    } finally {
      await browser.close()
      owner.close()
    }
  },
  'browser',
)
