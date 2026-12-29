import { expect, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

// The same shortcuts are in the permanent sidebar and the phone's drawer.
export async function sidebar(
  page: Page,
  destination:
    | 'Agents'
    | 'Board'
    | 'Tools'
    | 'Piteser home'
    | 'Projects'
    | 'Workflows'
    | 'Schedules'
    | 'Timeline',
) {
  const open = button(page, 'Open sidebar')
  const target = page
    .getByRole('complementary', { name: 'Private chats' })
    .getByRole('button', { name: destination, exact: true })
  await expect(open.or(target).first()).toBeVisible()
  if (!(await target.isVisible())) await open.click()
  await target.click()
}

export async function channels(page: Page) {
  await button(page, 'Inbox').click()
  await button(page, 'Channel activity').click()
}
