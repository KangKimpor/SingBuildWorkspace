import { expect, test } from './workspace-test'
import type { Page } from './workspace-test'

// The bottom sheet's drag starts from the grabber via motion's useDragControls. This guards the
// first drag after the sheet opens, which must not be swallowed while motion loads its drag feature.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

async function openQuickAdd(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
  await page.keyboard.press('c')
  const sheet = page.getByRole('dialog', { name: 'Quick add' })
  await expect(sheet).toBeVisible()
  const grabber = sheet.locator('.grabber')
  // Wait for the open spring to settle so the grabber stops moving before it is grabbed.
  let last = -1
  await expect.poll(async () => {
    const y = (await grabber.boundingBox())?.y ?? -1
    const settled = Math.abs(y - last) < 0.5
    last = y
    return settled
  }, { intervals: [100] }).toBe(true)
  return { sheet, grabber }
}

/** Drags the grabber down by `dy`, pausing `pauseMs` between steps so the release speed is real. */
async function dragGrabber(page: Page, grabber: ReturnType<Page['locator']>, dy: number, steps: number, pauseMs = 0) {
  const box = await grabber.boundingBox()
  if (!box) throw new Error('Sheet grabber must be visible')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x, y + (dy * i) / steps)
    if (pauseMs) await page.waitForTimeout(pauseMs)
  }
  await page.mouse.up()
}

test('a downward flick on the grabber dismisses the bottom sheet on the first try', async ({ page }) => {
  const { sheet, grabber } = await openQuickAdd(page)
  await dragGrabber(page, grabber, 420, 4)
  await expect(sheet).toHaveCount(0)
})

test('a short slow drag springs the sheet back open', async ({ page }) => {
  const { sheet, grabber } = await openQuickAdd(page)
  const before = (await sheet.boundingBox())!.y
  // 40 px over about 0.6 s is well under the 400 px/s flick speed.
  await dragGrabber(page, grabber, 40, 20, 30)
  await expect(sheet).toBeVisible()
  await expect.poll(async () => Math.abs((await sheet.boundingBox())!.y - before), { intervals: [100] }).toBeLessThan(2)
})
