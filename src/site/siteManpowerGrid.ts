import type { ManpowerDays, ManpowerRow } from './types'

export const GRID_COLS = 7

export type CellCoord = {
  row: number
  col: number
}

export type GridSelection = {
  anchor: CellCoord
  focus: CellCoord
}

export type GridRect = {
  top: number
  bottom: number
  left: number
  right: number
}

export type ParsedCellInput =
  | { ok: true; value: number | null }
  | { ok: false }

export type PasteResult = {
  rows: ManpowerRow[]
  appliedCount: number
  changedCount: number
  skippedInvalid: number
  clippedCount: number
  pastedRect: GridRect | null
}

export type ClearResult = {
  rows: ManpowerRow[]
  clearedCount: number
  changedCount: number
}

const NA_PATTERN = /^n\/?a$/i
const LIVE_DRAFT_PATTERN = /^[\s\u00A0]*(?:\d*|n(?:\/a?|a)?)[\s\u00A0]*$/i
const WHOLE_NUMBER_PATTERN = /^\d+$/

export function clampCoord(coord: CellCoord, rowCount: number, colCount = GRID_COLS): CellCoord {
  if (rowCount <= 0 || colCount <= 0) return { row: 0, col: 0 }
  return {
    row: Math.max(0, Math.min(rowCount - 1, coord.row)),
    col: Math.max(0, Math.min(colCount - 1, coord.col)),
  }
}

export function clampSelection(
  selection: GridSelection | null,
  rowCount: number,
  colCount = GRID_COLS,
): GridSelection | null {
  if (!selection || rowCount <= 0 || colCount <= 0) return null
  return {
    anchor: clampCoord(selection.anchor, rowCount, colCount),
    focus: clampCoord(selection.focus, rowCount, colCount),
  }
}

export function normalizeRect(selection: GridSelection): GridRect {
  return {
    top: Math.min(selection.anchor.row, selection.focus.row),
    bottom: Math.max(selection.anchor.row, selection.focus.row),
    left: Math.min(selection.anchor.col, selection.focus.col),
    right: Math.max(selection.anchor.col, selection.focus.col),
  }
}

export function isCellInRect(row: number, col: number, rect: GridRect | null): boolean {
  if (!rect) return false
  return row >= rect.top && row <= rect.bottom && col >= rect.left && col <= rect.right
}

export function rectCellCount(rect: GridRect): number {
  return Math.max(0, rect.bottom - rect.top + 1) * Math.max(0, rect.right - rect.left + 1)
}

export function stepCell(
  coord: CellCoord,
  dRow: number,
  dCol: number,
  rowCount: number,
  colCount = GRID_COLS,
): CellCoord {
  return clampCoord({ row: coord.row + dRow, col: coord.col + dCol }, rowCount, colCount)
}

/**
 * Moves right (`dir = 1`) or left (`dir = -1`), wrapping across row boundaries.
 * Returns `null` past the last cell or before the first cell so Tab can leave the grid naturally.
 */
export function tabStepCell(
  coord: CellCoord,
  dir: 1 | -1,
  rowCount: number,
  colCount = GRID_COLS,
): CellCoord | null {
  if (rowCount <= 0 || colCount <= 0) return null
  const nextCol = coord.col + dir
  if (nextCol >= 0 && nextCol < colCount) {
    return { row: coord.row, col: nextCol }
  }
  const nextRow = coord.row + dir
  if (nextRow < 0 || nextRow >= rowCount) return null
  return { row: nextRow, col: dir === 1 ? 0 : colCount - 1 }
}

/**
 * Parses a single manpower cell value.
 * Whole numbers >= 0 are kept as numbers; empty strings and "na"/"n/a" (any case) become `null` (N/A).
 */
export function parseManpowerCellInput(raw: string): ParsedCellInput {
  const trimmed = raw.replace(/\u00A0/g, ' ').trim()
  if (trimmed === '' || NA_PATTERN.test(trimmed)) {
    return { ok: true, value: null }
  }
  if (!WHOLE_NUMBER_PATTERN.test(trimmed)) {
    return { ok: false }
  }
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num) || num < 0) {
    return { ok: false }
  }
  return { ok: true, value: num }
}

/** Accepts digits and partial/complete "na" / "n/a" prefixes while typing in a cell. */
export function isValidLiveTypingInput(raw: string): boolean {
  return LIVE_DRAFT_PATTERN.test(raw)
}

/** Serializes a rectangular selection of day cells as tab-separated text (`null` N/A -> empty). */
export function serializeSelectionToTsv(rows: readonly ManpowerRow[], rect: GridRect): string {
  if (rows.length === 0) return ''
  const top = Math.max(0, Math.min(rows.length - 1, rect.top))
  const bottom = Math.max(top, Math.min(rows.length - 1, rect.bottom))
  const left = Math.max(0, Math.min(GRID_COLS - 1, rect.left))
  const right = Math.max(left, Math.min(GRID_COLS - 1, rect.right))

  const lines: string[] = []
  for (let r = top; r <= bottom; r++) {
    const row = rows[r]!
    const cells: string[] = []
    for (let c = left; c <= right; c++) {
      const value = row.days[c]
      cells.push(value === null || value === undefined ? '' : String(value))
    }
    lines.push(cells.join('\t'))
  }
  return lines.join('\n')
}

/**
 * Splits a clipboard TSV/newline block (e.g. from Excel or Google Sheets) into a 2D string matrix.
 * Strips a single trailing line break so Excel's trailing `\r\n` does not create a phantom empty row.
 */
export function parseTsvMatrix(text: string): string[][] {
  if (text === '') return []
  let normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (normalized.endsWith('\n')) {
    normalized = normalized.slice(0, -1)
  }
  return normalized.split('\n').map((line) => line.split('\t'))
}

/**
 * Pastes a TSV/newline block starting at `start`.
 * Cells outside the grid are clipped, invalid cells are skipped without overwriting existing data,
 * and blanks / "N/A" become `null`. Returns a fresh array without mutating `rows`.
 */
export function applyTsvPaste(
  rows: readonly ManpowerRow[],
  start: CellCoord,
  tsvText: string,
): PasteResult {
  const matrix = parseTsvMatrix(tsvText)
  if (matrix.length === 0 || rows.length === 0) {
    return {
      rows: rows.map((r) => ({ ...r, days: [...r.days] as ManpowerDays })),
      appliedCount: 0,
      changedCount: 0,
      skippedInvalid: 0,
      clippedCount: 0,
      pastedRect: null,
    }
  }

  const nextRows = rows.map((r) => ({ ...r, days: [...r.days] as ManpowerDays }))
  let appliedCount = 0
  let changedCount = 0
  let skippedInvalid = 0
  let clippedCount = 0
  let maxTargetRow = -1
  let maxTargetCol = -1

  for (let rOffset = 0; rOffset < matrix.length; rOffset++) {
    const line = matrix[rOffset]!
    const targetRow = start.row + rOffset
    if (targetRow < 0 || targetRow >= nextRows.length) {
      clippedCount += line.length
      continue
    }
    const row = nextRows[targetRow]!
    for (let cOffset = 0; cOffset < line.length; cOffset++) {
      const targetCol = start.col + cOffset
      if (targetCol < 0 || targetCol >= GRID_COLS) {
        clippedCount += 1
        continue
      }
      const parsed = parseManpowerCellInput(line[cOffset]!)
      if (!parsed.ok) {
        skippedInvalid += 1
        continue
      }
      appliedCount += 1
      if (targetRow > maxTargetRow) maxTargetRow = targetRow
      if (targetCol > maxTargetCol) maxTargetCol = targetCol
      if (row.days[targetCol] !== parsed.value) {
        row.days[targetCol] = parsed.value
        changedCount += 1
      }
    }
  }

  const pastedRect: GridRect | null =
    appliedCount > 0 && maxTargetRow >= start.row && maxTargetCol >= start.col
      ? { top: start.row, bottom: maxTargetRow, left: start.col, right: maxTargetCol }
      : null

  return {
    rows: nextRows,
    appliedCount,
    changedCount,
    skippedInvalid,
    clippedCount,
    pastedRect,
  }
}

/** Clears every day cell in `rect` to `null` (N/A) without mutating `rows`. */
export function clearSelectionToNa(rows: readonly ManpowerRow[], rect: GridRect): ClearResult {
  const nextRows = rows.map((r) => ({ ...r, days: [...r.days] as ManpowerDays }))
  if (nextRows.length === 0) {
    return { rows: nextRows, clearedCount: 0, changedCount: 0 }
  }
  const top = Math.max(0, Math.min(nextRows.length - 1, rect.top))
  const bottom = Math.max(top, Math.min(nextRows.length - 1, rect.bottom))
  const left = Math.max(0, Math.min(GRID_COLS - 1, rect.left))
  const right = Math.max(left, Math.min(GRID_COLS - 1, rect.right))

  let clearedCount = 0
  let changedCount = 0
  for (let r = top; r <= bottom; r++) {
    const row = nextRows[r]!
    for (let c = left; c <= right; c++) {
      clearedCount += 1
      if (row.days[c] !== null) {
        row.days[c] = null
        changedCount += 1
      }
    }
  }
  return { rows: nextRows, clearedCount, changedCount }
}
