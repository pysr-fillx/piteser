import { expect, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

// Follow the same sections and nested views on desktop and in the phone drawer.
export async function sidebar(
  page: Page,
  destination:
    | 'Manage bots'
    | 'Board'
    | 'Tools'
    | 'Piteser home'
    | 'Projects'
    | 'Workflows'
    | 'Schedules'
    | 'Timeline',
) {
  const open = button(page, 'Open sidebar')
  const rail = page.getByRole('complementary', { name: 'Private chats' })
  const automations = destination === 'Workflows' || destination === 'Schedules'
  const target =
    automations || destination === 'Board'
      ? rail.getByRole('link', { name: automations ? 'Automations' : 'Work', exact: true })
      : rail.getByRole('button', {
          name: destination,
          exact: true,
        })
  await expect(open.or(target).first()).toBeVisible()
  if (!(await target.isVisible())) await open.click()
  await target.click()
  if (destination === 'Board')
    await page
      .getByRole('group', { name: 'Work views' })
      .getByRole('button', { name: 'Board', exact: true })
      .click()
  if (automations)
    await page
      .getByRole('navigation', { name: 'Automations' })
      .getByRole('button', { name: destination })
      .click()
}

export async function channels(page: Page) {
  await button(page, 'Inbox').click()
  await button(page, 'Channel activity').click()
}
