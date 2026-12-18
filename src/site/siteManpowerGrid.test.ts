import { describe, expect, test } from 'vitest'
import {
  applyTsvPaste,
  clampSelection,
  clearSelectionToNa,
  isValidLiveTypingInput,
  normalizeRect,
  parseManpowerCellInput,
  parseTsvMatrix,
  serializeSelectionToTsv,
  stepCell,
  tabStepCell,
} from './siteManpowerGrid'
import type { ManpowerDays, ManpowerRow } from './types'

function row(id: string, trade: string, days: ManpowerDays): ManpowerRow {
  return { id, trade, type: 'Direct', days, remark: '' }
}

describe('parseManpowerCellInput', () => {
  test('parses whole numbers >= 0', () => {
    expect(parseManpowerCellInput('0')).toEqual({ ok: true, value: 0 })
    expect(parseManpowerCellInput('14')).toEqual({ ok: true, value: 14 })
    expect(parseManpowerCellInput('  25  ')).toEqual({ ok: true, value: 25 })
    expect(parseManpowerCellInput('007')).toEqual({ ok: true, value: 7 })
  })

  test('parses blanks and N/A variants (any case) as null', () => {
    expect(parseManpowerCellInput('')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('   ')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('na')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('NA')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('n/a')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('N/A')).toEqual({ ok: true, value: null })
    expect(parseManpowerCellInput('  N/a ')).toEqual({ ok: true, value: null })
  })

  test('rejects negative numbers, decimals, and non-numeric text', () => {
    expect(parseManpowerCellInput('-1')).toEqual({ ok: false })
    expect(parseManpowerCellInput('2.5')).toEqual({ ok: false })
    expect(parseManpowerCellInput('abc')).toEqual({ ok: false })
    expect(parseManpowerCellInput('4x')).toEqual({ ok: false })
    expect(parseManpowerCellInput('-')).toEqual({ ok: false })
  })

  test('isValidLiveTypingInput accepts digits and incremental N/A prefixes', () => {
    for (const draft of ['', '0', '42', 'n', 'N', 'na', 'NA', 'n/', 'n/a', 'N/A']) {
      expect(isValidLiveTypingInput(draft)).toBe(true)
    }
    for (const bad of ['-1', '1.2', 'abc', 'n/ab', '4a']) {
      expect(isValidLiveTypingInput(bad)).toBe(false)
    }
  })
})

describe('TSV serialize & parse', () => {
  test('serializes rectangular selections with N/A as empty cells', () => {
    const rows = [
      row('1', 'Painter', [null, 4, 0, 2, null, null, null]),
      row('2', 'Carpenter', [3, null, 5, 1, null, null, null]),
    ]
    expect(serializeSelectionToTsv(rows, { top: 0, bottom: 1, left: 0, right: 2 })).toBe(
      '\t4\t0\n3\t\t5',
    )
    expect(serializeSelectionToTsv(rows, { top: 0, bottom: 0, left: 0, right: 0 })).toBe('')
  })

  test('parses Excel CRLF, LF, trailing newline, and internal blank rows', () => {
    expect(parseTsvMatrix('')).toEqual([])
    expect(parseTsvMatrix('1\t2\t3\r\n4\t5\t6\r\n')).toEqual([
      ['1', '2', '3'],
      ['4', '5', '6'],
    ])
    expect(parseTsvMatrix('1\t\tN/A\n0\tbad\t7')).toEqual([
      ['1', '', 'N/A'],
      ['0', 'bad', '7'],
    ])
    expect(parseTsvMatrix('\r\n')).toEqual([['']])
    expect(parseTsvMatrix('1\n\n2\n')).toEqual([['1'], [''], ['2']])
  })

  test('applyTsvPaste pastes a 2x3 block, handles N/A/blanks, skips invalid, and clips to grid', () => {
    const initial = [
      row('1', 'Painter', [9, 9, 9, 9, 9, 9, 9]),
      row('2', 'Carpenter', [8, 8, 8, 8, 8, 8, 8]),
    ]
    const before = JSON.parse(JSON.stringify(initial))

    // Start at row 0, col 5 (only 2 cols left: col 5 and col 6), paste 3 rows x 3 cols
    const res = applyTsvPaste(initial, { row: 0, col: 5 }, '1\tN/A\t99\r\n-2\t\t77\r\n5\t6\t7\r\n')

    expect(initial).toEqual(before) // immutable
    expect(res.rows[0]!.days).toEqual([9, 9, 9, 9, 9, 1, null])
    // row 1 col 5 had invalid "-2" so existing 8 is preserved; col 6 had "" -> null
    expect(res.rows[1]!.days).toEqual([8, 8, 8, 8, 8, 8, null])
    expect(res.appliedCount).toBe(3)
    expect(res.changedCount).toBe(3)
    expect(res.skippedInvalid).toBe(1)
    expect(res.clippedCount).toBe(5) // 1 col clipped on row 0, 1 on row 1, 3 on row 2
    expect(res.pastedRect).toEqual({ top: 0, bottom: 1, left: 5, right: 6 })
  })
})

describe('grid selection & navigation helpers', () => {
  test('normalizeRect handles reversed drag/Shift selections', () => {
    expect(normalizeRect({ anchor: { row: 3, col: 5 }, focus: { row: 1, col: 2 } })).toEqual({
      top: 1,
      bottom: 3,
      left: 2,
      right: 5,
    })
  })

  test('stepCell clamps to grid bounds and tabStepCell wraps rows', () => {
    expect(stepCell({ row: 0, col: 0 }, -1, -1, 3)).toEqual({ row: 0, col: 0 })
    expect(stepCell({ row: 2, col: 6 }, 1, 1, 3)).toEqual({ row: 2, col: 6 })

    expect(tabStepCell({ row: 0, col: 6 }, 1, 3)).toEqual({ row: 1, col: 0 })
    expect(tabStepCell({ row: 1, col: 0 }, -1, 3)).toEqual({ row: 0, col: 6 })
    expect(tabStepCell({ row: 2, col: 6 }, 1, 3)).toBeNull()
    expect(tabStepCell({ row: 0, col: 0 }, -1, 3)).toBeNull()
  })

  test('clearSelectionToNa clears a rectangular range to null without mutating input', () => {
    const initial = [
      row('1', 'Painter', [1, 2, 3, null, null, null, null]),
      row('2', 'Carpenter', [4, null, 6, null, null, null, null]),
    ]
    const result = clearSelectionToNa(initial, { top: 0, bottom: 1, left: 0, right: 1 })
    expect(initial[0]!.days[0]).toBe(1)
    expect(result.rows[0]!.days).toEqual([null, null, 3, null, null, null, null])
    expect(result.rows[1]!.days).toEqual([null, null, 6, null, null, null, null])
    expect(result.clearedCount).toBe(4)
    expect(result.changedCount).toBe(3)
  })

  test('clampSelection returns null when no rows remain', () => {
    expect(clampSelection({ anchor: { row: 2, col: 6 }, focus: { row: 3, col: 8 } }, 2)).toEqual({
      anchor: { row: 1, col: 6 },
      focus: { row: 1, col: 6 },
    })
    expect(clampSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }, 0)).toBeNull()
  })
})
