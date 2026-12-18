import { expect, test } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { weeklyWorkbook } from './export/workbook'
import type { NbcActivity } from './types'

// Split from projects.test.ts so this 13 s export runs on its own worker beside the BP02 reconciliation test.

test.skipIf(!existsSync('.private/nbc-bp02/initial.json'))('BP02 export keeps its hierarchy column and floor code when a handler is reassigned', () => {
  const { activities } = JSON.parse(readFileSync('.private/nbc-bp02/initial.json', 'utf8')) as { activities: NbcActivity[] }
  const template = new Uint8Array(readFileSync('.private/nbc-bp02/template.xlsx'))
  const leaf = activities.find(a => a.editable && a.handler === 'Sitha' && a.wbs === '1.8.1.3.1.1.1')!
  const files = unzipSync(weeklyWorkbook(template, activities.map(a => a.id === leaf.id ? { ...a, handler: 'Kheng' } : a), [], '2026-10-25').bytes)
  const text = strFromU8(files['xl/worksheets/sheet6.xml']!)
  const row = [...new DOMParser().parseFromString(text, 'application/xml').querySelectorAll('row')].find(r => r.querySelector('c[r^="A"]')?.textContent?.includes(leaf.wbs) || r.textContent?.includes(leaf.wbs))
  expect(row?.querySelector('c[r^="N"]')?.textContent).toBe('L18')
  expect(row?.textContent).toContain(leaf.name)
}, 120000)
