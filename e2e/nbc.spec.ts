import { expect, test } from './workspace-test'
import type { Page } from './workspace-test'
import AxeBuilder from '@axe-core/playwright'
import { existsSync, readFileSync } from 'node:fs'
import { fixtureActivities, fixtureProject } from '../src/nbc/test-fixture'
import { submissionId, transitionSubmission } from '../src/nbc/submissions'
import type { SubmissionState } from '../src/nbc/submissions'
import type { NbcSubmission } from '../src/nbc/types'

const now = new Date('2026-10-27T07:05:00Z'), current = '2026-10-25', last = '2026-10-18'
async function setup(page: Page, data: SubmissionState = { activities: fixtureActivities(), submissions: [], summaries: [] }) {
  await page.clock.install({ time: now })
  await page.addInitScript(({ data, project }) => { if (!localStorage.getItem('kw-workspace-v1')) localStorage.setItem('kw-workspace-v1', JSON.stringify({ pages: [], tasks: [], projects: [project], nbc_activities: data.activities, nbc_submissions: data.submissions, nbc_summaries: data.summaries, scratchpad: '', taskViews: [] })) }, { data, project: fixtureProject })
}
async function open(page: Page) { await page.goto('/projects-progress/nbc-bp03/update?handler=Tola'); await expect(page.getByLabel('This week % for 1.6.1.2')).toBeVisible() }
async function edit(page: Page, value: string) { await page.getByLabel('This week % for 1.6.1.2').fill(value); await expect(page.getByText('Draft saved', { exact: true })).toBeVisible() }
async function confirm(page: Page, note?: string, label = 'Confirm update') {
  await page.getByRole('button', { name: label, exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Confirm update' }); if (note) await sheet.getByLabel(/Weekly note/).fill(note)
  await sheet.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(page.getByText(/^Confirmed Tue/)).toBeVisible()
}
function historical(): SubmissionState {
  let state: SubmissionState = { activities: fixtureActivities(), submissions: [], summaries: [] }
  for (const [week, progress] of [[last, .4], [current, .8]] as const) {
    const s: NbcSubmission = { id: submissionId('nbc-bp03', week, 'Tola'), projectId: 'nbc-bp03', weekStart: week, handler: 'Tola', status: 'draft', confirmedAt: null, confirmedBy: null, late: false, note: '', entries: [{ activityId: 'nbc:1.6.1.2', previous: .25, progress, remark: '' }], updatedAt: now.toISOString() }
    state.submissions.push(s); state = transitionSubmission(state, s.id, 'confirm', 'guest', now)
  }
  state.summaries.push({ id: 'old', projectId: 'nbc-bp03', weekStart: '2026-01-04', overall: .2, previous: .1, contributions: { Tola: .1 }, updatedAt: now.toISOString() })
  state.submissions.push({ ...state.submissions[0]!, id: 'old-update', weekStart: '2026-01-04' })
  return state
}
test('autosaved draft survives reload without changing live progress, then confirms in one click', async ({ page }) => {
  await setup(page); await open(page)
  await expect(page.getByRole('tab')).toHaveCount(0)
  await expect(page.getByLabel('Reporting date')).toHaveCount(0)
  await expect(page.locator('tr[data-wbs="GR&P"]')).toHaveCount(0)
  await expect(page.getByLabel('This week % for 1.6.1.1', { exact: true })).toHaveCount(0)
  await edit(page, '62.5%')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kw-workspace-v1')!).nbc_activities.find((a: { id: string }) => a.id === 'nbc:1.6.1.2').progress)).toBe(.25)
  await page.reload(); await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('62.5%')
  await confirm(page, 'Crane coordination complete'); await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: 'Overview', exact: true }).click()
  await expect(page.getByText('1 of 6 handlers updated this week')).toBeVisible()
  await page.getByRole('button', { name: 'Expand Tola', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Tola this week update' })).toContainText('Updated')
})
test('no-change confirmation and short-window Undo keep a saved editable draft', async ({ page }) => {
  await setup(page); await open(page)
  await confirm(page, undefined, 'Confirm, no changes')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByLabel('This week % for 1.6.1.2')).toBeVisible()
  await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
})
test('confirmed update edits and deletes through a small popover, restoring previous values', async ({ page }) => {
  await setup(page); await open(page); await edit(page, '50'); await confirm(page)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await edit(page, '75'); await confirm(page)
  await page.getByRole('button', { name: 'Update actions', exact: true }).click()
  await page.getByRole('button', { name: 'Delete update', exact: true }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('25')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kw-workspace-v1')!).nbc_activities.find((a: { id: string }) => a.id === 'nbc:1.6.1.2').progress)).toBe(.25)
})
test('Overview keeps last week and older history read-only', async ({ page }) => {
  await setup(page, historical()); await page.goto('/projects-progress/nbc-bp03/overview')
  await expect(page.getByRole('link', { name: 'Past Updates' })).toHaveCount(0)
  await expect(page.getByRole('row')).toHaveCount(8)
  await page.getByRole('button', { name: 'Expand Tola', exact: true }).click()
  await page.getByRole('button', { name: 'Actions for Tola Last week', exact: true }).click()
  const lastWeekDialog = page.getByRole('dialog', { name: 'Actions for Tola Last week' })
  await expect(lastWeekDialog.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(lastWeekDialog).toBeHidden()
  await page.getByRole('button', { name: 'Older weeks', exact: true }).click()
  await page.getByRole('button', { name: /^Actions for Tola 4 Jan/ }).click()
  const olderDialog = page.getByRole('dialog', { name: /^Actions for Tola 4 Jan/ })
  await expect(olderDialog.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
  await expect(olderDialog.getByRole('button', { name: 'Export CSV', exact: true })).toBeVisible()
  await expect(olderDialog.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(olderDialog).toBeHidden()
  await page.locator('.nbc-trend').getByRole('button', { name: 'Table', exact: true }).click()
  await expect(page.locator('.nbc-trend tbody tr')).toHaveCount(3)
  await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: 'Update Progress', exact: true }).click()
  await expect(page.getByText(/25 Oct – 31 Oct/).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Who is updating?' })).toBeVisible()
  await page.locator('.nbc-gate-list').getByRole('button', { name: /^Lychhinh/ }).click()
  await page.getByRole('button', { name: 'Continue as Lychhinh', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Last week', exact: true })).toHaveCount(0)
})
test('tabs are Overview, Activities, Update Progress, Material List and old Past Updates links land on Overview', async ({ page }) => {
  await setup(page); await page.goto('/projects-progress/nbc-bp03/past')
  await expect(page).toHaveURL(/\/overview/)
  await expect(page.locator('.nbc-tabs a')).toHaveText(['Overview', 'Project Progress', 'Update Progress', 'Material List'])
  await page.goto('/projects-progress/nbc-bp03/board?wbs=1.6.1.2')
  await expect(page).toHaveURL(/\/activities\?wbs=1\.6\.1\.2$/)
  await expect(page.locator('.nbc-views')).toHaveCount(0)
  await expect(page.locator('.nbc-tabs a[aria-current=page]')).toHaveText('Project Progress')
})
test('Activities shows real WBS numbers with deeper levels indented and no editable progress', async ({ page }) => {
  await setup(page); await page.goto('/projects-progress/nbc-bp03/activities')
  await expect(page.getByRole('columnheader')).toHaveText(['WBS', 'Description', 'Previous week %', 'This week %', 'Remark', 'Handler'])
  const pad = (wbs: string) => page.locator(`tr[data-wbs="${wbs}"] td:nth-child(2)`).evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineStart))
  expect(await pad('1.6.1.1')).toBeGreaterThan(await pad('1.6.1'))
  await expect(page.locator('tr[data-wbs="GR&P"]')).toHaveCount(0)
  await expect(page.locator('tbody input')).toHaveCount(0)
  await expect(page.locator('tr[data-wbs="1.6.1"] .nbc-group-handlers')).toHaveText('Sitha, Tola')
  await expect(page.locator('tr[data-wbs="1.6.1.2"]')).toContainText('Install board')
  await expect(page.locator('tr[data-wbs="1.6.1.2"] td').last()).toHaveText('Tola')
  await expect(page.getByRole('button', { name: 'Install board', exact: true })).toHaveCount(0)
})
test('invalid text keeps its group open and blocks confirmation and GR&P is gone', async ({ page }) => {
  await setup(page); await open(page)
  await expect(page.locator('tr[data-wbs="GR&P"]')).toHaveCount(0)
  await page.getByLabel('This week % for 1.6.1.2').fill('bad')
  await page.getByRole('button', { name: 'Collapse 1.6.1', exact: true }).click()
  await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('bad')
  await page.getByRole('button', { name: /^Confirm/ }).click()
  await expect(page.getByRole('alert')).toContainText('numeric')
  await expect(page.getByText(/^Confirmed Tue/)).toHaveCount(0)
})
test('Last week is disabled when the handler has no last-week update, and a fully complete handler is locked', async ({ page }) => {
  await setup(page, { activities: fixtureActivities(), submissions: [], summaries: [] })
  await page.goto('/projects-progress/nbc-bp03/update?handler=Sitha')
  await expect(page.getByRole('heading', { name: 'Sitha is complete' })).toBeVisible()
  await expect(page.getByText(/Every activity assigned to Sitha is at 100%/)).toBeVisible()
  await expect(page.getByLabel('This week % for 1.6.1.1')).toHaveCount(0)
  await page.getByRole('button', { name: 'Choose another handler', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Sitha/ })).toBeDisabled()
  await page.locator('.nbc-gate-list').getByRole('button', { name: /^Lychhinh/ }).click()
  await page.getByRole('button', { name: 'Continue as Lychhinh', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Last week', exact: true })).toHaveCount(0)
  await expect(page.getByText(/Nothing needs an update/)).toBeVisible()
})
for (const viewport of [{ width: 1920, height: 1080 }, { width: 820, height: 1180 }, { width: 393, height: 852 }]) for (const theme of ['light']) test(`responsive current-week editor ${viewport.width} ${theme}`, async ({ page }) => {
  await setup(page); await page.setViewportSize(viewport); await open(page)
  await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), theme)
  if (viewport.width < 768) {
    await page.getByLabel('This week % for 1.6.1.2').fill('45.25')
    await expect(page.locator('.ph-update-bar .nbc-status')).toContainText('Saved')
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    const bar = await page.locator('.ph-update-bar').boundingBox()
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(viewport.height)
    const scan = await new AxeBuilder({ page }).include('.nbc-project').analyze(); expect(scan.violations).toEqual([])
    await page.screenshot({ path: `test-results/nbc-update-${viewport.width}-${theme}.png`, fullPage: true })
    await page.getByRole('button', { name: 'Confirm update', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Confirm update' })).toBeInViewport()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('45.25')
    await page.setViewportSize({ width: 393, height: 520 }); await expect(page.getByRole('button', { name: 'Confirm update', exact: true })).toBeInViewport()
    await page.setViewportSize(viewport)
    await page.goto('/projects-progress/nbc-bp03/activities')
    await page.locator('.ptopbar').getByRole('button', { name: 'Search activity', exact: true }).click()
    await page.locator('.ptopbar').getByRole('searchbox', { name: 'Search activity', exact: true }).fill('Install')
    await expect(page.getByRole('button', { name: /Install board/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    await page.screenshot({ path: `test-results/nbc-progress-expanded-${viewport.width}-${theme}.png`, fullPage: true })
    return
  }
  await edit(page, '45.25')
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  const bar = await page.locator('.nbc-update-bar').boundingBox(), table = await page.locator('.nbc-update .nbc-wbs-scroll').boundingBox()
  expect(table!.height).toBeGreaterThan(viewport.height * .35)
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(viewport.height)
  expect(bar!.y - (table!.y + table!.height)).toBeLessThan(50)
  const scan = await new AxeBuilder({ page }).include('.nbc-project').analyze(); expect(scan.violations).toEqual([])
  await page.screenshot({ path: `test-results/nbc-update-${viewport.width}-${theme}.png`, fullPage: true })
  await page.getByRole('button', { name: 'Expand editor', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Collapse editor' })).toHaveAttribute('aria-pressed', 'true')
  // Expanded keeps the project tabs and header actions in one bar; only the title block goes (D-152).
  await expect(page.locator('.nbc-tabs')).toBeVisible()
  await expect(page.locator('.nbc-project-header > :not(.nbc-project-actions)').first()).toBeHidden()
  const expandedTable = await page.locator('.nbc-update .nbc-wbs-scroll').boundingBox()
  // The tab bar stays when expanded (D-152), so the gain is smaller on short screens; the table never shrinks.
  expect(expandedTable!.height).toBeGreaterThanOrEqual(table!.height)
  expect(expandedTable!.width).toBeGreaterThan(viewport.width - 60)
  await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('45.25')
  await page.getByRole('button', { name: 'Confirm update', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Confirm update' })).toBeInViewport()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.screenshot({ path: `test-results/nbc-update-expanded-${viewport.width}-${theme}.png`, fullPage: true })
  await page.getByRole('button', { name: 'Collapse editor', exact: true }).click()
  await expect(page.locator('.nbc-tabs')).toBeVisible()
  await expect(page.getByLabel('This week % for 1.6.1.2')).toHaveValue('45.25')
  await page.setViewportSize(viewport)
  await page.goto('/projects-progress/nbc-bp03/activities')
  await page.getByLabel('Search activity').fill('Install')
  await page.getByRole('button', { name: 'Expand editor', exact: true }).click()
  await expect(page.locator('.nbc-tabs')).toBeVisible()
  await expect(page.getByLabel('Search activity')).toHaveValue('Install')
  await expect(page.locator('tr[data-wbs="1.6.1.2"]')).toBeVisible()
  const progressTable = await page.locator('.nbc-activities .nbc-wbs-scroll').boundingBox()
  expect(progressTable!.width).toBeGreaterThan(viewport.width - 60)
  expect(progressTable!.height).toBeGreaterThan(viewport.height * .4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  await page.screenshot({ path: `test-results/nbc-progress-expanded-${viewport.width}-${theme}.png`, fullPage: true })
  await page.getByRole('button', { name: 'Collapse editor', exact: true }).click()
  await expect(page.locator('.nbc-tabs')).toBeVisible()
  await expect(page.getByLabel('Search activity')).toHaveValue('Install')

})
for (const width of [320, 393, 1440]) for (const theme of ['light']) test(`approved progress cards at ${width}px ${theme}`, async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width, height: 1000 })
  await page.addInitScript(theme => localStorage.setItem('kw-theme', theme), theme)
  await page.goto('/projects-progress/nbc-bp03/overview')
  if (width < 768) await page.getByRole('button', { name: /^Handler contributions/ }).click()
  const panel = page.getByRole('region', { name: 'Handler updates' })
  const track = page.getByRole('progressbar', { name: 'Tola progress on assigned work', exact: true })
  expect(Number(await track.getAttribute('value'))).toBeGreaterThan(0)
  await expect(panel.getByText(/^Adds 18\.75% of the project · /)).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Kheng progress on assigned work', exact: true })).toHaveAttribute('value', '0')
  expect((await track.boundingBox())!.width).toBeGreaterThan((await panel.boundingBox())!.width * .75)
  await expect(panel.locator('.nbc-contribution')).toHaveCount(0)
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.getByRole('button', { name: 'Expand Tola', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Older weeks', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Collapse Tola', exact: true }).click()
  if (width < 768) await page.getByRole('button', { name: /^Completion breakdown/ }).click()
  await page.getByRole('button', { name: 'Work area', exact: true }).click()
  const breakdown = page.getByRole('region', { name: 'Work area', exact: true })
  await expect(breakdown.getByRole('progressbar', { name: 'Test area progress', exact: true })).toHaveAttribute('value', '0.4375')
  const cardsRegion = width < 768 ? '.ph-group' : '.nbc-progress-panels'
  expect((await new AxeBuilder({ page }).include(cardsRegion).analyze()).violations).toEqual([])
  await page.locator(cardsRegion).screenshot({ path: `test-results/progress-cards-${width}-${theme}.png` })
  await breakdown.getByRole('link').filter({ hasText: 'Test area' }).click()
  await expect(page).toHaveURL(/\/activities\?area=Test\+area$/)
  await expect(page.getByRole('button', { name: 'Remove Test area filter', exact: true })).toBeVisible()
})

test.describe('mobile progress work', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 393]) test(`touch editing and long project lists at ${width}px`, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 852 })
    const base = fixtureActivities()
    const activities = [base[0]!, base[1]!, ...Array.from({ length: 200 }, (_, i) => ({ ...base[2]!, id: `mobile-${i}`, wbs: `1.6.1.${i + 3}`, name: `Site inspection ${i + 1} with a long activity description to read on a phone`, relativeWeight: 1 / 200, globalWeight: .8 / 200, order: i + 2 }))]
    await setup(page, { activities, submissions: [], summaries: [] })
    await page.goto('/projects-progress/nbc-bp03/activities')
    await page.getByRole('button', { name: /Test area/ }).tap()
    await expect(page.getByRole('button', { name: /Survey/ })).toBeVisible()
    await page.locator('.ptopbar').getByRole('button', { name: 'Search activity', exact: true }).tap()
    await page.locator('.ptopbar').getByRole('searchbox', { name: 'Search activity', exact: true }).fill('Site inspection 200 ')
    await expect(page.getByRole('button', { name: /Site inspection 200/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    await page.goto('/projects-progress/nbc-bp03/update?handler=Tola')
    const input = page.getByLabel('This week % for 1.6.1.3', { exact: true })
    await input.fill('45.25')
    expect((await input.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await page.getByRole('button', { name: 'Add remark for 1.6.1.3', exact: true }).tap()
    const remark = page.getByLabel('Remark for 1.6.1.3', { exact: true })
    await remark.fill('Inspection complete with a long remark to review on mobile.')
    expect((await remark.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await page.getByRole('button', { name: 'Confirm update', exact: true }).tap()
    const sheet = page.getByRole('dialog', { name: 'Confirm update' })
    // The sheet slides up from the bottom edge; measure where it settles.
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const box = await sheet.boundingBox()
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect(input).toHaveValue('45.25')
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    await page.screenshot({ path: `test-results/progress-touch-${width}.png`, fullPage: browserName !== 'webkit' })
  })
})

test('real BOQ keeps all seven handler groups usable without shared GR&P', async ({ page }) => {
  const file = '.private/nbc-bp03/initial.json'; test.skip(!existsSync(file), 'Private dataset excluded from Git')
  const { activities } = JSON.parse(readFileSync(file, 'utf8'))
  await setup(page, { activities, submissions: [], summaries: [] }); await page.goto('/projects-progress/nbc-bp03/update')
  // A local extract older than d8fd4c2 has no Vuth rows; a handler with nothing assigned has no group to toggle.
  const handlers = ['Sitha','Lychhinh','Chhorvaon','Srun','Kheng','Vuth','Tola'].filter((h) => activities.some((a: { handler?: string }) => a.handler === h))
  for (const handler of handlers) {
    await page.getByRole('button', { name: new RegExp(`^${handler}`) }).click(); await page.getByRole('button', { name: `Continue as ${handler}`, exact: true }).click()
    await expect(page.locator('tr[data-wbs="GR&P"]')).toHaveCount(0)
    const group = page.locator('.nbc-update tr[data-group=true] button').last(); await group.click(); await expect(group).toHaveAttribute('aria-expanded', 'false'); await group.click(); await expect(group).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('button', { name: /^Change handler/ }).click()
  }
  await page.locator('.nbc-tabs').getByRole('link', { name: 'Project Progress', exact: true }).click(); await expect(page.getByRole('table', { name: 'Activities by WBS', exact: true })).toBeVisible()
})

test('long descriptions wrap in full without clipping on Update Progress and Project Progress', async ({ page }) => {
  const base = fixtureActivities()[1]!
  const node = (wbs: string, parent: string | null, patch: Partial<typeof base>) => ({
    ...base, id: `rm:${wbs}`, wbs, name: `N ${wbs}`, parentId: parent ? `rm:${parent}` : null,
    editable: false, relativeWeight: 1, globalWeight: 0, baseline: 0, progress: 0, history: [], ...patch,
  })
  const longSection = 'CORRIDOR AND LOBBY - INTERIOR DESIGN (ID) FULL PACKAGE'
  const longTask = 'Install Motorised Sheer Drapery and Manual Blackout Drapery with Pelmet Box, Curtain Track, and Tiebacks'
  const rooms = Array.from({ length: 16 }, (_, i) => `R${i + 1}`)
  const roomActivities = [
    node('1', null, { name: 'Floor 9', order: 1, roomList: rooms }),
    node('1.1', '1', { name: longSection, order: 2, item: 'B' }),
    node('1.1.1', '1.1', { name: 'Wall Finishes and Drapery Installation Package', order: 3, item: 'XI' }),
    node('1.1.1.1', '1.1.1', { name: longTask, order: 4 }),
    ...rooms.map((room, i) => node(`1.1.1.1.${i + 1}`, '1.1.1.1', { name: `${longTask} — ${room}`, order: 5 + i, editable: true, room, handler: 'Tola', progress: 0.25, globalWeight: 1 / rooms.length })),
  ]
  await setup(page, { activities: roomActivities, submissions: [], summaries: [] })
  await page.setViewportSize({ width: 1280, height: 900 })

  for (const url of ['/projects-progress/nbc-bp03/update?handler=Tola', '/projects-progress/nbc-bp03/activities']) {
    await page.goto(url)
    for (const text of [longSection, longTask]) {
      const nameEl = page.locator('.nbc-rooms .nbc-name', { hasText: text }).first()
      await expect(nameEl).toBeVisible()
      const metrics = await nameEl.evaluate((el) => {
        const s = getComputedStyle(el)
        const desc = el.closest('.nbc-desc') as HTMLElement
        const tr = el.closest('tr') as HTMLElement
        return {
          whiteSpace: s.whiteSpace,
          textOverflow: s.textOverflow,
          lineClamp: s.webkitLineClamp,
          noHorizontalClip: el.scrollWidth <= el.clientWidth + 1,
          noVerticalClip: el.scrollHeight <= el.clientHeight + 1,
          descNoClip: desc.scrollHeight <= desc.clientHeight + 1,
          rowHeight: tr.getBoundingClientRect().height,
        }
      })
      expect(metrics.whiteSpace).toBe('normal')
      expect(metrics.textOverflow).not.toBe('ellipsis')
      expect(metrics.lineClamp).toBe('none')
      expect(metrics.noHorizontalClip).toBe(true)
      expect(metrics.noVerticalClip).toBe(true)
      expect(metrics.descNoClip).toBe(true)
      expect(metrics.rowHeight).toBeGreaterThan(40)
    }
  }
})
