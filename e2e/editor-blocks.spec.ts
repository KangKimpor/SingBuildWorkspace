import { expect, test } from './workspace-test'
import type { Page } from './workspace-test'

// The page editor's custom BlockNote blocks (src/components/RichEditor.tsx) built with createReactBlockSpec.
// Nothing else exercises them locally (cloud.spec.ts needs live QA accounts), so this guards BlockNote upgrades.

async function slashInsert(page: Page, query: string, option: RegExp) {
  await page.keyboard.type(`/${query}`)
  const item = page.getByRole('option', { name: option }).first()
  await expect(item).toBeVisible()
  await item.click()
}

async function savedContent(page: Page, needle: string) {
  await page.waitForFunction(
    (text) =>
      JSON.parse(localStorage.getItem('kw-workspace-v1') || '{}').pages?.some(
        (p: { content?: unknown }) => JSON.stringify(p.content || []).includes(text),
      ),
    needle,
  )
}

test('slash menu inserts Callout and Bookmark blocks that save and survive a reload', async ({ page }) => {
  await page.goto('/p/new')
  await page.getByRole('textbox', { name: 'Page title', exact: true }).fill('Block check')
  const editor = page.locator('.bn-editor')
  await editor.click()

  await slashInsert(page, 'callout', /Callout/)
  await page.keyboard.type('Pour slab on Monday')
  await expect(editor.locator('.editor-callout')).toContainText('Pour slab on Monday')

  // A new paragraph below the callout, then a bookmark block with its URL field.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await slashInsert(page, 'bookmark', /Bookmark/)
  const url = editor.getByRole('textbox', { name: 'Bookmark URL' })
  await expect(url).toBeVisible()
  await url.fill('https://example.com/site-plan')
  await expect(editor.getByRole('link', { name: /Open bookmark/ })).toHaveAttribute('href', 'https://example.com/site-plan')

  await savedContent(page, 'https://example.com/site-plan')
  await savedContent(page, 'Pour slab on Monday')

  await page.reload()
  const reloaded = page.locator('.bn-editor')
  await expect(reloaded.locator('.editor-callout')).toContainText('Pour slab on Monday')
  await expect(reloaded.getByRole('textbox', { name: 'Bookmark URL' })).toHaveValue('https://example.com/site-plan')
})
