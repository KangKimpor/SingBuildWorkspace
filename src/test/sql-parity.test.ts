import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { BATCH_KEYS, MAX_BATCH_STRING, MAX_BATCHES, batchesPatch, cleanBatch } from '@/mat/stage'
import { MARK_LABELS, PCT_CELLS, QTY_CELLS } from '@/mat/types'
import type { EditableColKey, MatItem } from '@/mat/types'
import { EXTENDED_DEADLINES, MAX_REMARK_LENGTH, UNDO_SECONDS } from '@/nbc/submissions'

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations')

/**
 * Finds the most recent `create [or replace] function <fullName>(...)` body across sorted SQL migrations.
 * Mirrors the live schema contract without touching any remote database.
 */
function latestFunctionBody(fullName: string): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  const escaped = fullName.replace('.', '\\.')
  const headerRe = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${escaped}\\s*\\(`, 'ig')
  let found = ''
  for (const file of files) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8')
    for (const match of sql.matchAll(headerRe)) {
      const start = match.index!
      const dollarStart = sql.indexOf('$$', start)
      if (dollarStart < 0) continue
      const dollarEnd = sql.indexOf('$$', dollarStart + 2)
      if (dollarEnd < 0) continue
      found = sql.slice(start, dollarEnd + 2)
    }
  }
  expect(found, `Could not find SQL definition for ${fullName}`).not.toBe('')
  return found
}

function parseSqlQuotedList(listSql: string): string[] {
  return [...listSql.matchAll(/'([^']*)'/g)].map((m) => m[1]!)
}

test('kw_private.mat_valid_field matches TypeScript Material field, mark, and batch rules', () => {
  const body = latestFunctionBody('kw_private.mat_valid_field')

  // 1. Numeric/cell keys: QTY_CELLS + PCT_CELLS
  const cellMatch = body.match(/if\s+p_key\s+in\s*\(([^)]+)\)\s+then/i)
  expect(cellMatch).not.toBeNull()
  const sqlCellKeys = new Set(parseSqlQuotedList(cellMatch![1]!))
  // The server still accepts the legacy Not Yet PO cell (hidden in the app since D-151) so older saved edits stay valid.
  expect(sqlCellKeys).toEqual(new Set([...QTY_CELLS, ...PCT_CELLS, 'notYetPo']))

  // 2. Editable string column keys (short 0..200 + long 0..2000) match EditableColKey
  const colMatches = [...body.matchAll(/elsif\s+p_key\s+in\s*\(([^)]+)\)\s+then[\s\S]*?length\(p_value #>> '\{\}'\)\s+between\s+0\s+and\s+(?:200|2000)/gi)]
  expect(colMatches).toHaveLength(2)
  const sqlEditableCols = new Set(colMatches.flatMap((m) => parseSqlQuotedList(m[1]!)))
  const tsEditableCols: Record<EditableColKey, true> = {
    no: true, code: true, pic: true, bp02: true, location: true, brand: true, source: true,
    msPlan: true, msActual: true, msApprovedPlan: true, msApproved: true, msStatus: true,
    ssPlan: true, ssActual: true, ssApproved: true,
    poPlan: true, poActual: true, startPlan: true, prodPlan: true, shipPlan: true, arrPlan: true, arrActual: true, unit: true,
    description: true, spec: true, procRemarks: true,
  }
  expect(sqlEditableCols).toEqual(new Set(Object.keys(tsEditableCols)))

  // 3. Mark values match '' + MARK_LABELS keys
  const markMatch = body.match(/elsif\s+p_key\s*=\s*'mark'\s+then[\s\S]*?\(p_value #>> '\{\}'\)\s+in\s*\(([^)]+)\)/i)
  expect(markMatch).not.toBeNull()
  expect(new Set(parseSqlQuotedList(markMatch![1]!))).toEqual(new Set(['', ...Object.keys(MARK_LABELS)]))

  // 4. Batch keys, max count (1..12), and string length limit (1..40)
  const batchKeyMatch = body.match(/kv\.k\s+not\s+in\s*\(([^)]+)\)/i)
  expect(batchKeyMatch).not.toBeNull()
  expect(new Set(parseSqlQuotedList(batchKeyMatch![1]!))).toEqual(new Set(BATCH_KEYS))

  const batchCountMatch = body.match(/jsonb_array_length\(p_value\)\s+between\s+1\s+and\s+(\d+)/i)
  expect(batchCountMatch).not.toBeNull()
  expect(Number(batchCountMatch![1])).toBe(MAX_BATCHES)

  const batchStrLenMatch = body.match(/length\(kv\.v #>> '\{\}'\)\s+not\s+between\s+1\s+and\s+(\d+)/i)
  expect(batchStrLenMatch).not.toBeNull()
  expect(Number(batchStrLenMatch![1])).toBe(MAX_BATCH_STRING)
})

test('cleanBatch and batchesPatch enforce kw_private.mat_valid_field batch constraints', () => {
  const dirty = cleanBatch({
    id: '',
    qty: Number.NaN,
    startPlan: 'x'.repeat(80),
    arr: '',
  })
  expect(dirty.id).toBe('b1')
  expect('qty' in dirty).toBe(false)
  expect(dirty.startPlan).toHaveLength(MAX_BATCH_STRING)
  expect('arr' in dirty).toBe(false)

  const item: MatItem = {
    id: 'm1',
    package: 'bp03',
    sheet: 'id',
    pos: 1,
    kind: 'item',
    data: { cols: {}, cells: { total: { v: 100 } } },
    edits: { batches: [{ id: 'b1', qty: 100, start: '2026-11-20' }] },
    updatedAt: '2026-11-20T00:00:00Z',
  }
  const tooMany = Array.from({ length: MAX_BATCHES + 5 }, (_, i) => ({
    id: `b${i + 1}`,
    qty: 1,
    start: '2026-11-20',
  }))
  const patch = batchesPatch(item, tooMany, '2026-11-25')
  expect(Array.isArray(patch.batches)).toBe(true)
  expect((patch.batches as unknown[]).length).toBe(MAX_BATCHES)

  const emptyPatch = batchesPatch(item, [], '2026-11-25')
  expect(emptyPatch).toEqual({ batches: null })
})

test('kw_private.nbc_deadline matches EXTENDED_DEADLINES in src/nbc/submissions.ts', () => {
  const body = latestFunctionBody('kw_private.nbc_deadline')
  const sqlExtensions: Record<string, string> = {}
  for (const m of body.matchAll(/when\s+week\s*=\s*date\s*'(\d{4}-\d{2}-\d{2})'\s+then\s+date\s*'(\d{4}-\d{2}-\d{2})'/gi)) {
    sqlExtensions[m[1]!] = `${m[2]!}T00:00:00+07:00`
  }
  expect(sqlExtensions).toEqual(EXTENDED_DEADLINES)
  expect(body).toMatch(/else\s+week\s*\+\s*6\b/i)
})

test('kw_private.nbc_submission_write matches UNDO_SECONDS and MAX_REMARK_LENGTH', () => {
  const body = latestFunctionBody('kw_private.nbc_submission_write')
  const undoMatch = body.match(/'undoUntil',\s*stamp\s*\+\s*interval\s*'(\d+)\s+seconds?'/i)
  expect(undoMatch).not.toBeNull()
  expect(Number(undoMatch![1])).toBe(UNDO_SECONDS)

  const noteMatch = body.match(/length\(coalesce\(payload->>'note',\s*''\)\)\s*>\s*(\d+)/i)
  expect(noteMatch).not.toBeNull()
  expect(Number(noteMatch![1])).toBe(MAX_REMARK_LENGTH)

  const remarkMatch = body.match(/length\(e->>'remark'\)\s*>\s*(\d+)/i)
  expect(remarkMatch).not.toBeNull()
  expect(Number(remarkMatch![1])).toBe(MAX_REMARK_LENGTH)
})
