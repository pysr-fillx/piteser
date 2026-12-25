import { test as base, expect, type Page } from '@playwright/test'
import { serve, type Fixture } from './fixture.ts'

const test = base.extend<{ app: Fixture }>({ app: serve })
test.use({ viewport: { width: 466, height: 678 }, hasTouch: true, isMobile: true })

async function setVisualHeight(page: Page, height: number, scale = 1) {
  await page.evaluate(
    ({ height, scale }) => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, 'height', { value: height, configurable: true })
      Object.defineProperty(viewport, 'scale', { value: scale, configurable: true })
      viewport.dispatchEvent(new Event('resize'))
    },
    { height, scale },
  )
}

test('the installed briefing recovers when the Duo retains the cover keyboard height', async ({
  page,
  app,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await page.goto(app.origin)
  await page.getByLabel('One-time code').fill(app.code())
  await page.getByRole('button', { name: 'Connect device' }).click()
  await page.getByRole('button', { name: /Not now|Continue/ }).click()
  const root = page.locator('#root')
  const field = page.getByRole('textbox', { name: 'Message Piteser' })
  await field.fill('Keep this private')
  await setVisualHeight(page, 306)
  await expect(root).toHaveCSS('height', '306px')

  // Measured in the Home Screen app. After the keyboard closes the visual
  // height can stay short, even on the next rotation. The portrait layout
  // itself may also exclude 82 points for the status bar.
  for (const [width, height, stale] of [
    [951, 669, 601],
    [669, 869, 519],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(field).not.toBeFocused()
    await setVisualHeight(page, stale)
    await expect(root).toHaveCSS('height', height + 'px')
    await expect(field).toHaveValue('Keep this private')
  }
  await setVisualHeight(page, 360, 2)
  await expect(root).toHaveCSS('height', '869px')
  await field.focus()
  await setVisualHeight(page, 519)
  await expect(root).toHaveCSS('height', '519px')
  await field.blur()
  // A genuinely shorter window must keep the controls above its lower edge.
  await page.evaluate(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 519 })
  })
  await setVisualHeight(page, 519)
  await expect(root).toHaveCSS('height', '519px')
  await page.evaluate(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 869 })
  })
  await setVisualHeight(page, 519)
  await expect(root).toHaveCSS('height', '869px')
  await page.getByRole('button', { name: 'Send message' }).tap()
  await expect(page.getByRole('article')).toContainText('Keep this private')
})
