import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { addDays } from '@/nbc/submissions'
import { excelSerial } from '@/mat/workbookExport'
import {
  buildSlidePreview,
  calcContractualDates,
  calcManpower,
  calcOverall,
  previousWeekOf,
  sortWeeks,
} from './calc'
import type { ManpowerRow, SiteTracker, SiteWeek } from './types'

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const escapeXml = (text: string) =>
  text
    // oxlint-disable-next-line no-control-regex -- stripping illegal XML 1.0 control chars prevents Excel repair prompts.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

const ATTR = (name: string) => new RegExp(`\\s${name}="([^"]*)"`)
const attr = (tag: string, name: string) => ATTR(name).exec(tag)?.[1]

function colLetter(n: number): string {
  let s = ''
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) {
    s = String.fromCharCode(65 + ((x - 1) % 26)) + s
  }
  return s
}

const MAX_COL = 16384 // XFD
const MAX_ROW = 1048576

const unescapeFormulaXml = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')

const escapeFormulaXml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

function parseCellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(ref)
  if (!m) return null
  const col = [...m[1]!.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
  const row = Number(m[2])
  if (col < 1 || col > MAX_COL || row < 1 || row > MAX_ROW) return null
  return { col, row }
}

// A single A1 reference, optionally sheet-qualified, anchored at the current scan position.
const CELL_REF_RE =
  /((?:'(?:[^']|'')+'|(?:\[[^\]]*\])?[A-Za-z_\\][A-Za-z0-9_.]*)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_.($])/y

/**
 * Shifts every relative A1 reference in an (XML-unescaped) formula by `dRow` / `dCol`.
 * Leaves string literals, function names, defined names, booleans, and `$`-anchored parts untouched.
 */
function shiftFormulaRefs(formula: string, dRow: number, dCol: number): string {
  let out = ''
  let i = 0
  const len = formula.length
  while (i < len) {
    const ch = formula[i]!
    if (ch === '"') {
      // Copy a double-quoted string literal verbatim, handling doubled `""` escapes.
      let j = i + 1
      while (j < len) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            j += 2
            continue
          }
          j++
          break
        }
        j++
      }
      out += formula.slice(i, j)
      i = j
      continue
    }

    const prev = i > 0 ? formula[i - 1]! : ''
    if (!/[A-Za-z0-9_.\\$']/.test(prev)) {
      CELL_REF_RE.lastIndex = i
      const m = CELL_REF_RE.exec(formula)
      if (m) {
        const [whole, qualifier = '', colAbs, colLetters, rowAbs, rowDigits] = m
        const col = [...colLetters!.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
        const row = Number(rowDigits)
        // Function names such as LOG10( / ATAN2( look like cell refs; leave them alone.
        const next = formula[i + whole.length] ?? ''
        if (col >= 1 && col <= MAX_COL && row >= 1 && row <= MAX_ROW && next !== '(') {
          const nextCol = col + (colAbs ? 0 : dCol)
          const nextRow = row + (rowAbs ? 0 : dRow)
          if (nextCol < 1 || nextCol > MAX_COL || nextRow < 1 || nextRow > MAX_ROW) {
            out += `${qualifier}#REF!`
          } else {
            out += `${qualifier}${colAbs}${colLetter(nextCol)}${rowAbs}${nextRow}`
          }
          i += whole.length
          continue
        }
      }
    }

    out += ch
    i++
  }
  return out
}

/**
 * Expands every shared-formula group in a worksheet XML into standalone `<f>` formulas.
 * Masters lose `t="shared"`, `ref`, and `si`; children are materialized with row/column-shifted
 * copies of the master formula; orphaned children (no master `si` in the sheet) have their
 * `<f>` element removed so Excel never reports a corrupt shared-formula group.
 */
export function unshareFormulas(sheetXml: string): string {
  if (!sheetXml.includes('t="shared"')) return sheetXml

  const masters = new Map<string, { formula: string; row: number; col: number }>()
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
  const formulaRe = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/g

  // Pass 1: collect shared-formula masters (cells carrying the formula text and/or `ref`).
  for (const cellMatch of sheetXml.matchAll(cellRe)) {
    const inner = cellMatch[2]
    if (!inner || !inner.includes('t="shared"')) continue
    const cellRef = attr(cellMatch[1]!, 'r')
    const pos = cellRef ? parseCellRef(cellRef) : null
    if (!pos) continue
    for (const fMatch of inner.matchAll(formulaRe)) {
      const fAttrs = fMatch[1] ?? ''
      if (attr(fAttrs, 't') !== 'shared') continue
      const si = attr(fAttrs, 'si')
      if (si === undefined) continue
      const body = fMatch[2]
      const hasRef = attr(fAttrs, 'ref') !== undefined
      const hasBody = body !== undefined && body.length > 0
      if ((hasRef || hasBody) && !masters.has(si)) {
        masters.set(si, { formula: unescapeFormulaXml(body ?? ''), row: pos.row, col: pos.col })
      }
    }
  }

  // Pass 2: rewrite each shared `<f>` element.
  return sheetXml.replace(cellRe, (whole, cellAttrs: string, inner: string | undefined) => {
    if (!inner || !inner.includes('t="shared"')) return whole
    const cellRef = attr(cellAttrs, 'r')
    const pos = cellRef ? parseCellRef(cellRef) : null

    const nextInner = inner.replace(formulaRe, (full, fAttrs: string, body: string | undefined) => {
      if (attr(fAttrs, 't') !== 'shared') return full
      const si = attr(fAttrs, 'si')
      if (si === undefined) return full
      const hasRef = attr(fAttrs, 'ref') !== undefined
      const hasBody = body !== undefined && body.length > 0

      if (hasRef || hasBody) {
        // Master: keep its formula text, drop shared-group attributes.
        return `<f>${body ?? ''}</f>`
      }

      const master = masters.get(si)
      if (!master || !pos) {
        // Orphaned child: remove just the `<f>` element (cell and cached value stay intact).
        return ''
      }
      const shifted = shiftFormulaRefs(master.formula, pos.row - master.row, pos.col - master.col)
      return `<f>${escapeFormulaXml(shifted)}</f>`
    })

    if (nextInner === inner) return whole
    return `<c${cellAttrs}>${nextInner}</c>`
  })
}

type CellPatch =
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'empty' }

/**
 * Replaces or inserts specific cells inside a worksheet XML string while preserving each cell's `s` style attribute,
 * and clears cached `<v>` values from formula cells so Excel recalculates them fresh on open.
 */
function patchSheetXml(xml: string, patches: Map<string, CellPatch>): { xml: string; written: number } {
  xml = unshareFormulas(xml)
  let written = 0
  const seen = new Set<string>()

  const buildCell = (ref: string, styleAttr: string, patch: CellPatch) => {
    if (patch.kind === 'empty') {
      return `<c r="${ref}"${styleAttr}/>`
    }
    if (patch.kind === 'number') {
      return `<c r="${ref}"${styleAttr}><v>${patch.value}</v></c>`
    }
    return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(patch.value)}</t></is></c>`
  }

  // 1. Replace existing patched cells and clear cached formula values
  let out = xml.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, attrs: string, inner: string | undefined) => {
    const ref = attr(attrs, 'r')
    if (ref && patches.has(ref)) {
      seen.add(ref)
      written++
      const s = attr(attrs, 's')
      const styleAttr = s !== undefined ? ` s="${s}"` : ''
      return buildCell(ref, styleAttr, patches.get(ref)!)
    }
    // Clear cached <v> on formula cells so Excel recalculates cleanly
    if (inner && /<f\b/.test(inner)) {
      const cleanedInner = inner.replace(/<v\b[^>]*\/>|<v\b[^>]*>[\s\S]*?<\/v>/g, '')
      const cleanedAttrs = attrs.replace(/\st="[^"]*"/g, '')
      return `<c${cleanedAttrs}>${cleanedInner}</c>`
    }
    return whole
  })

  // 2. Insert any patched cells that didn't exist in the XML yet (e.g., previously blank cells)
  const missingByRow = new Map<number, { ref: string; colNum: number; patch: CellPatch }[]>()
  for (const [ref, patch] of patches) {
    if (seen.has(ref) || patch.kind === 'empty') continue
    const m = /^([A-Z]+)(\d+)$/.exec(ref)
    if (!m) continue
    const colNum = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
    const row = Number(m[2]!)
    const list = missingByRow.get(row) ?? []
    list.push({ ref, colNum, patch })
    missingByRow.set(row, list)
  }

  if (missingByRow.size > 0) {
    for (const [rowNum, items] of missingByRow) {
      items.sort((a, b) => a.colNum - b.colNum)
      const rowRe = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`)
      const inserted = items.map((it) => {
        written++
        return buildCell(it.ref, '', it.patch)
      }).join('')
      if (rowRe.test(out)) {
        out = out.replace(rowRe, (_m, open: string, body: string, close: string) => {
          // Insert each cell in column order
          const existingCells = [...body.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].map((cm) => {
            const r = attr(cm[0], 'r') ?? ''
            const colStr = /^([A-Z]+)/.exec(r)?.[1] ?? ''
            const cNum = [...colStr].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
            return { cNum, xml: cm[0] }
          })
          const merged = [
            ...existingCells,
            ...items.map((it) => ({ cNum: it.colNum, xml: buildCell(it.ref, '', it.patch) })),
          ].sort((a, b) => a.cNum - b.cNum)
          return `${open}${merged.map((x) => x.xml).join('')}${close}`
        })
      } else {
        out = out.replace('</sheetData>', `<row r="${rowNum}">${inserted}</row></sheetData>`)
      }
    }
  }

  return { xml: out, written }
}

const MP_FIRST_TRADE_ROW = 7
const MP_DAY_COLS = ['D', 'E', 'F', 'G', 'H', 'I', 'J'] as const

function extractColStyles(rowXml: string): Map<string, string> {
  const styles = new Map<string, string>()
  for (const m of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
    const ref = attr(m[1]!, 'r')
    const s = attr(m[1]!, 's')
    const col = ref ? /^([A-Z]+)/.exec(ref)?.[1] : undefined
    if (col && s !== undefined) styles.set(col, ` s="${s}"`)
  }
  return styles
}

function rowOpenAttrs(rowXml: string, newRowNum: number): string {
  const openTag = /^<row\b([^>]*?)(?:\/>|>)/.exec(rowXml)?.[1] ?? ''
  const withoutR = openTag.replace(/\sr="[^"]*"/g, '')
  return `<row r="${newRowNum}"${withoutR}>`
}

function clearCachedFormulaValues(xml: string): string {
  return xml.replace(/<c\b([^>]*?)>([\s\S]*?)<\/c>/g, (whole, attrs: string, inner: string) => {
    if (!/<f\b/.test(inner)) return whole
    const cleanedInner = inner.replace(/<v\b[^>]*\/>|<v\b[^>]*>[\s\S]*?<\/v>/g, '')
    const cleanedAttrs = attrs.replace(/\st="[^"]*"/g, '')
    return `<c${cleanedAttrs}>${cleanedInner}</c>`
  })
}

export function shiftFormulaRowRefs(
  formula: string,
  oldTotalRow: number,
  newTotalRow: number,
  oldLastTradeRow: number,
  newLastTradeRow: number,
): string {
  // One pass so a rewritten trade range is never shifted again as a TOTAL-row ref (adding one trade used to turn
  // B7:B17 into B7:B18 and then B7:B19, pulling the TOTAL row into "Largest trade").
  // Trade ranges (B7:B17, K7:K17) end at the last trade row; a range that already reaches the TOTAL row or beyond
  // (left by that old bug) is clamped back too. Lone TOTAL-row refs (D18, K18) move with the TOTAL row.
  const refRe = new RegExp(
    `(\\$?[A-Z]{1,3}\\$?${MP_FIRST_TRADE_ROW}:\\$?[A-Z]{1,3}\\$?)(\\d+)\\b|(\\$?[A-Z]{1,3}\\$?)(\\d+)\\b`,
    'g',
  )
  let next = formula.replace(refRe, (whole, rangeHead?: string, rangeEnd?: string, cellHead?: string, cellRow?: string) => {
    if (rangeHead !== undefined && rangeEnd !== undefined) {
      const end = Number(rangeEnd)
      return end >= oldLastTradeRow && end <= oldTotalRow + 1 ? `${rangeHead}${newLastTradeRow}` : whole
    }
    if (cellHead !== undefined && cellRow !== undefined && Number(cellRow) === oldTotalRow) {
      return `${cellHead}${newTotalRow}`
    }
    return whole
  })
  // Guard Largest trade formula when all counts are 0 so Excel shows "—" instead of a 0-count trade
  if (/INDEX\(B7:B\d+,MATCH\(MAX\(K7:K\d+\),K7:K\d+,0\)\)/.test(next) && !/^IF\(MAX\(K7:K\d+\)=0/.test(next)) {
    next = `IF(MAX(K7:K${newLastTradeRow})=0,"—",${next})`
  }
  return next
}

function shiftTailRowXml(
  rowXml: string,
  oldRowNum: number,
  delta: number,
  oldTotalRow: number,
  newTotalRow: number,
  oldLastTradeRow: number,
  newLastTradeRow: number,
): string {
  const newRowNum = oldRowNum + delta
  const isSelfClosing = /^<row\b[^>]*\/>$/.test(rowXml.trim())
  if (isSelfClosing) {
    return rowXml.replace(/\br="\d+"/, `r="${newRowNum}"`)
  }
  const shiftedRow = rowXml.replace(/^(<row\b[^>]*?)\br="\d+"/, `$1r="${newRowNum}"`)
  return shiftedRow.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (_whole, attrs: string, inner: string | undefined) => {
    const ref = attr(attrs, 'r')
    const col = ref ? /^([A-Z]+)/.exec(ref)?.[1] : undefined
    const nextAttrs = col ? attrs.replace(/\br="[A-Z]+\d+"/, `r="${col}${newRowNum}"`) : attrs
    if (inner === undefined) return `<c${nextAttrs}/>`
    if (/<f\b/.test(inner)) {
      const cleanedAttrs = nextAttrs.replace(/\st="[^"]*"/g, '')
      const updatedInner = inner
        .replace(/<v\b[^>]*\/>|<v\b[^>]*>[\s\S]*?<\/v>/g, '')
        .replace(/(<f\b[^>]*>)([\s\S]*?)(<\/f>)/, (_fm, fOpen: string, fBody: string, fClose: string) =>
          `${fOpen}${shiftFormulaRowRefs(fBody, oldTotalRow, newTotalRow, oldLastTradeRow, newLastTradeRow)}${fClose}`,
        )
      return `<c${cleanedAttrs}>${updatedInner}</c>`
    }
    return `<c${nextAttrs}>${inner}</c>`
  })
}

/**
 * Dynamically adapts the MANPOWER worksheet XML to any number of trades (fewer or more than the template's 11 rows).
 * Rebuilds trade rows starting at row 7 with the template's exact cell styles, moves the TOTAL row and KPI summary
 * rows up or down, and rewrites all SUM / KPI formulas, mergeCells, dataValidations, and sheet dimension refs.
 */
function patchManpowerSheetXml(xml: string, manpower: readonly ManpowerRow[]): { xml: string; written: number } {
  xml = unshareFormulas(xml)
  const sdMatch = /<sheetData>([\s\S]*?)<\/sheetData>/.exec(xml)
  if (!sdMatch) return { xml, written: 0 }

  const rowEntries: { r: number; xml: string }[] = []
  for (const m of sdMatch[1]!.matchAll(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)) {
    const rStr = attr(m[0], 'r')
    if (rStr) rowEntries.push({ r: Number(rStr), xml: m[0] })
  }

  // Locate the existing TOTAL row in the B..L template layout (dynamically so re-patching an adapted workbook works)
  const totalEntry = rowEntries.find((e) => e.r >= MP_FIRST_TRADE_ROW && /SUM\(D7:D\d+\)/.test(e.xml))

  if (!totalEntry) {
    // Fallback to cell-level patching if this sheet has an unexpected custom layout
    const fallback = new Map<string, CellPatch>()
    manpower.forEach((row, idx) => {
      const r = MP_FIRST_TRADE_ROW + idx
      fallback.set(`B${r}`, { kind: 'text', value: row.trade })
      fallback.set(`C${r}`, { kind: 'text', value: row.type })
      for (let d = 0; d < 7; d++) {
        const value = row.days[d]
        fallback.set(
          `${colLetter(4 + d)}${r}`,
          typeof value === 'number' && Number.isFinite(value) ? { kind: 'number', value } : { kind: 'empty' },
        )
      }
      fallback.set(`L${r}`, row.remark ? { kind: 'text', value: row.remark } : { kind: 'empty' })
    })
    return patchSheetXml(xml, fallback)
  }

  const oldTotalRow = totalEntry.r
  const oldLastTradeRow = Math.max(MP_FIRST_TRADE_ROW, oldTotalRow - 1)
  const templateTradeRow =
    rowEntries.find((e) => e.r === MP_FIRST_TRADE_ROW)?.xml ??
    `<row r="${MP_FIRST_TRADE_ROW}" spans="2:12" ht="21" customHeight="1"></row>`

  const tradeStyles = extractColStyles(templateTradeRow)
  const totalStyles = extractColStyles(totalEntry.xml)
  const sOf = (map: Map<string, string>, col: string) => map.get(col) ?? ''

  const effectiveRows: readonly ManpowerRow[] =
    manpower.length > 0
      ? manpower
      : [{ id: 'empty', trade: '', type: '', days: [0, 0, 0, 0, 0, 0, 0], remark: '' }]

  const newLastTradeRow = MP_FIRST_TRADE_ROW + effectiveRows.length - 1
  const newTotalRow = newLastTradeRow + 1
  const delta = newTotalRow - oldTotalRow

  const headerRows = rowEntries
    .filter((e) => e.r < MP_FIRST_TRADE_ROW)
    .map((e) => clearCachedFormulaValues(e.xml))

  let written = 0
  const builtTradeRows = effectiveRows.map((row, idx) => {
    const r = MP_FIRST_TRADE_ROW + idx
    const cells: string[] = []
    cells.push(
      row.trade
        ? `<c r="B${r}"${sOf(tradeStyles, 'B')} t="inlineStr"><is><t xml:space="preserve">${escapeXml(row.trade)}</t></is></c>`
        : `<c r="B${r}"${sOf(tradeStyles, 'B')}/>`,
    )
    cells.push(
      row.type
        ? `<c r="C${r}"${sOf(tradeStyles, 'C')} t="inlineStr"><is><t xml:space="preserve">${escapeXml(row.type)}</t></is></c>`
        : `<c r="C${r}"${sOf(tradeStyles, 'C')}/>`,
    )
    MP_DAY_COLS.forEach((col, d) => {
      const value = row.days[d]
      if (typeof value === 'number' && Number.isFinite(value)) {
        cells.push(`<c r="${col}${r}"${sOf(tradeStyles, col)}><v>${value}</v></c>`)
      } else {
        // N/A days are written as an empty cell: SUM/AVERAGE formulas treat them as blank (0).
        cells.push(`<c r="${col}${r}"${sOf(tradeStyles, col)}/>`)
      }
    })
    cells.push(`<c r="K${r}"${sOf(tradeStyles, 'K')}><f>SUM(D${r}:J${r})</f></c>`)
    cells.push(
      row.remark
        ? `<c r="L${r}"${sOf(tradeStyles, 'L')} t="inlineStr"><is><t xml:space="preserve">${escapeXml(row.remark)}</t></is></c>`
        : `<c r="L${r}"${sOf(tradeStyles, 'L')}/>`,
    )
    written += 10
    return `${rowOpenAttrs(templateTradeRow, r)}${cells.join('')}</row>`
  })

  // Rebuild TOTAL row with explicit SUM formulas across D..K
  const totalCells: string[] = [
    `<c r="B${newTotalRow}"${sOf(totalStyles, 'B')} t="inlineStr"><is><t xml:space="preserve">TOTAL</t></is></c>`,
    `<c r="C${newTotalRow}"${sOf(totalStyles, 'C')}/>`,
    ...(['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'] as const).map(
      (col) => `<c r="${col}${newTotalRow}"${sOf(totalStyles, col)}><f>SUM(${col}${MP_FIRST_TRADE_ROW}:${col}${newLastTradeRow})</f></c>`,
    ),
    `<c r="L${newTotalRow}"${sOf(totalStyles, 'L')}/>`,
  ]
  const builtTotalRow = `${rowOpenAttrs(totalEntry.xml, newTotalRow)}${totalCells.join('')}</row>`

  const tailRows = rowEntries
    .filter((e) => e.r > oldTotalRow)
    .map((e) => shiftTailRowXml(e.xml, e.r, delta, oldTotalRow, newTotalRow, oldLastTradeRow, newLastTradeRow))

  const newSheetData = `<sheetData>${[...headerRows, ...builtTradeRows, builtTotalRow, ...tailRows].join('')}</sheetData>`
  let out = xml.replace(/<sheetData>[\s\S]*?<\/sheetData>/, newSheetData)

  // Shift any merged cell ranges at or below the TOTAL row
  if (delta !== 0) {
    out = out.replace(/<mergeCell\b([^>]*?)ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"([^>]*?)\/>/g, (whole, pre: string, c1: string, r1Str: string, c2: string, r2Str: string, post: string) => {
      const r1 = Number(r1Str)
      const r2 = Number(r2Str)
      if (r1 >= oldTotalRow) {
        return `<mergeCell${pre}ref="${c1}${r1 + delta}:${c2}${r2 + delta}"${post}/>`
      }
      return whole
    })

    // Shift worksheet dimension end row
    out = out.replace(/<dimension\b([^>]*?)ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"([^>]*?)\/>/, (_m, pre: string, c1: string, r1Str: string, c2: string, r2Str: string, post: string) => {
      const nextEnd = Math.max(newTotalRow, Number(r2Str) + delta)
      return `<dimension${pre}ref="${c1}${r1Str}:${c2}${nextEnd}"${post}/>`
    })
  }

  // Update Type dropdown data validation range (C7:C{lastTradeRow})
  out = out.replace(
    new RegExp(`(sqref="[^"]*\\bC${MP_FIRST_TRADE_ROW}:C)${oldLastTradeRow}(\\b[^"]*")`, 'g'),
    `$1${newLastTradeRow}$2`,
  )

  return { xml: out, written }
}

function stripDanglingSheetDrawings(files: Record<string, Uint8Array>): void {
  for (const path of Object.keys(files)) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) continue
    const xml = strFromU8(files[path]!)
    if (!/<drawing\b/.test(xml)) continue
    const relsPath = path.replace('xl/worksheets/', 'xl/worksheets/_rels/') + '.rels'
    const defined = new Map<string, string>()
    if (files[relsPath]) {
      const relsXml = strFromU8(files[relsPath]!)
      for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/>/g)) {
        const id = attr(m[1]!, 'Id')
        const target = attr(m[1]!, 'Target')
        if (id && target) {
          const resolved = target.startsWith('/')
            ? target.slice(1)
            : target.startsWith('../')
              ? `xl/${target.slice(3)}`
              : `xl/worksheets/${target}`
          defined.set(id, resolved)
        }
      }
    }
    const cleaned = xml.replace(/<drawing\b([^>]*?)\/>/g, (whole, attrs: string) => {
      const rId = attr(attrs, 'r:id')
      if (!rId) return ''
      const target = defined.get(rId)
      if (!target || !files[target]) return ''
      return whole
    })
    if (cleaned !== xml) {
      files[path] = strToU8(cleaned)
    }
  }
}

function dropCalcChain(files: Record<string, Uint8Array>): void {
  delete files['xl/calcChain.xml']
  if (files['[Content_Types].xml']) {
    const ct = strFromU8(files['[Content_Types].xml']!).replace(
      /<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g,
      '',
    )
    files['[Content_Types].xml'] = strToU8(ct)
  }
  if (files['xl/_rels/workbook.xml.rels']) {
    const rels = strFromU8(files['xl/_rels/workbook.xml.rels']!).replace(
      /<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/g,
      '',
    )
    files['xl/_rels/workbook.xml.rels'] = strToU8(rels)
  }
}

function moveSheetAfter(wbXml: string, sheetName: string, afterSheetName: string): string {
  const sheetsMatch = /<sheets>([\s\S]*?)<\/sheets>/.exec(wbXml)
  if (!sheetsMatch) return wbXml
  const tags = [...sheetsMatch[1]!.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => m[0])
  const nameOf = (tag: string) => attr(tag, 'name') ?? ''
  const fromIdx = tags.findIndex((t) => nameOf(t) === sheetName)
  const afterIdx = tags.findIndex((t) => nameOf(t) === afterSheetName)
  if (fromIdx < 0 || afterIdx < 0) return wbXml

  let nextTags = tags
  if (fromIdx !== afterIdx + 1) {
    const moved = tags[fromIdx]!
    const without = tags.filter((_, i) => i !== fromIdx)
    const insertAt = without.findIndex((t) => nameOf(t) === afterSheetName) + 1
    nextTags = [...without.slice(0, insertAt), moved, ...without.slice(insertAt)]
  }

  let out = wbXml.replace(/<sheets>[\s\S]*?<\/sheets>/, `<sheets>${nextTags.join('')}</sheets>`)

  // Re-sync definedName localSheetId attributes to match the final 0-based sheet order
  const indexByName = new Map(nextTags.map((t, i) => [nameOf(t), i]))
  out = out.replace(
    /(<definedName\b[^>]*?\blocalSheetId=")(\d+)("[^>]*>)([\s\S]*?)(<\/definedName>)/g,
    (whole, pre: string, _oldId: string, mid: string, body: string, close: string) => {
      const m = /^(?:'([^']+)'|([^!']+))!/.exec(body.trim())
      const refSheet = (m?.[1] ?? m?.[2] ?? '').replace(/''/g, "'")
      const idx = indexByName.get(refSheet)
      if (idx === undefined) return whole
      return `${pre}${idx}${mid}${body}${close}`
    },
  )

  return out
}

function sheetPathsFromZip(files: Record<string, Uint8Array>): Map<string, string> {
  const wbXml = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']!) : ''
  const relsXml = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']!) : ''
  if (!wbXml || !relsXml) throw new Error('Invalid Excel workbook: missing workbook metadata.')

  const relTarget = new Map<string, string>()
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/>/g)) {
    const id = attr(m[1]!, 'Id')
    const target = attr(m[1]!, 'Target')
    if (id && target) {
      const normalized = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target}`
      relTarget.set(id, normalized)
    }
  }

  const map = new Map<string, string>()
  for (const m of wbXml.matchAll(/<sheet\b([^>]*?)\/>/g)) {
    const name = attr(m[1]!, 'name')
    const rId = attr(m[1]!, 'r:id')
    if (name && rId && relTarget.has(rId)) {
      map.set(name, relTarget.get(rId)!)
    }
  }
  return map
}

export interface PatchSiteResult {
  bytes: Uint8Array
  sheetsUpdated: number
  cellsWritten: number
}

/**
 * Patches all 12 yellow sheets of an uploaded `Chamkarmon_Site Progress Tracking.xlsx` workbook in place,
 * keeping every chart, style, conditional format, print setup, and Slide 2 link formula intact.
 */
export function patchSiteWorkbook(
  templateBytes: Uint8Array,
  tracker: SiteTracker,
  weeks: readonly SiteWeek[],
  weekStart: string,
): PatchSiteResult {
  const files = unzipSync(templateBytes)
  const paths = sheetPathsFromZip(files)
  if (!paths.has('EXECUTIVE SUMMARY') || !paths.has('Ground Floor') || !paths.has('MANPOWER') || !paths.has('S-CURVE')) {
    throw new Error('This file does not look like the Chamkarmon Site Progress Tracking workbook.')
  }

  const sorted = sortWeeks(weeks)
  const week = sorted.find((w) => w.weekStart === weekStart)
  if (!week) throw new Error('Selected reporting week was not found.')
  const prevWeek = previousWeekOf(sorted, weekStart)

  let sheetsUpdated = 0
  let cellsWritten = 0

  const applySheet = (sheetName: string, patches: Map<string, CellPatch>, stripBlankCf = false) => {
    const path = paths.get(sheetName)
    if (!path || !files[path]) return
    const res = patchSheetXml(strFromU8(files[path]!), patches)
    const xml = stripBlankCf
      ? res.xml.replace(/<conditionalFormatting\b[^>]*>[\s\S]*?<\/conditionalFormatting>/g, '')
      : res.xml
    files[path] = strToU8(xml)
    sheetsUpdated++
    cellsWritten += res.written
  }

  // 1. EXECUTIVE SUMMARY
  const esPatches = new Map<string, CellPatch>()
  const info = tracker.info
  esPatches.set('D7', { kind: 'text', value: info.projectTitle })
  esPatches.set('D8', { kind: 'text', value: info.location })
  esPatches.set('D9', { kind: 'text', value: info.architect })
  esPatches.set('D10', { kind: 'text', value: info.contractor })
  esPatches.set('D11', { kind: 'text', value: info.scope })
  esPatches.set('D12', { kind: 'text', value: info.workAreas })
  if (/^\d{4}-\d{2}-\d{2}$/.test(info.commenceDate)) {
    esPatches.set('B16', { kind: 'number', value: excelSerial(info.commenceDate) })
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(info.completionDate)) {
    esPatches.set('D16', { kind: 'number', value: excelSerial(info.completionDate) })
  } else {
    esPatches.set('D16', { kind: 'text', value: 'TBC' })
  }
  if (week.plannedPct !== null) {
    esPatches.set('B20', { kind: 'number', value: week.plannedPct })
  } else {
    esPatches.set('B20', { kind: 'text', value: 'TBC' })
  }
  esPatches.set('B24', { kind: 'text', value: week.reportNo || `WK-${String(week.weekNo).padStart(2, '0')}` })
  esPatches.set('D24', { kind: 'number', value: excelSerial(week.weekStart) })
  esPatches.set('F24', { kind: 'text', value: info.preparedBy })
  esPatches.set('G24', { kind: 'text', value: info.checkedBy })
  esPatches.set('H24', { kind: 'text', value: info.approvedBy })

  for (let i = 0; i < 6; i++) {
    const kw = week.keyWorks[i]?.trim() ?? ''
    const nw = week.nextWeekPlan[i]?.trim() ?? ''
    esPatches.set(`B${29 + i}`, kw ? { kind: 'text', value: kw } : { kind: 'empty' })
    esPatches.set(`E${29 + i}`, nw ? { kind: 'text', value: nw } : { kind: 'empty' })
  }
  applySheet('EXECUTIVE SUMMARY', esPatches)

  // 2. All 9 Floor & Common Work sheets (construction & handover default to 0%, Design Stage stays blank when TBC)
  for (const floor of tracker.structure.floors) {
    const flPatches = new Map<string, CellPatch>()
    for (const cat of floor.categories) {
      const allowBlank = cat.stage === 'design'
      const leaves = cat.subgroups.length > 0 ? cat.subgroups.flatMap((s) => s.activities) : cat.activities
      for (const a of leaves) {
        const prevVal = prevWeek?.progress[a.id]
        const currVal = week.progress[a.id]
        flPatches.set(
          `D${a.excelRow}`,
          typeof prevVal === 'number' ? { kind: 'number', value: prevVal } : allowBlank ? { kind: 'empty' } : { kind: 'number', value: 0 },
        )
        flPatches.set(
          `F${a.excelRow}`,
          typeof currVal === 'number' ? { kind: 'number', value: currVal } : allowBlank ? { kind: 'empty' } : { kind: 'number', value: 0 },
        )
      }
    }
    applySheet(floor.sheetName, flPatches, true)
  }

  // 3. MANPOWER — adapts rows, TOTAL formulas, KPI formulas, merges & data validations to current trades
  const mpPath = paths.get('MANPOWER')
  if (mpPath && files[mpPath]) {
    const mpRes = patchManpowerSheetXml(strFromU8(files[mpPath]!), week.manpower)
    files[mpPath] = strToU8(mpRes.xml)
    sheetsUpdated++
    cellsWritten += mpRes.written
  }

  // 4. S-CURVE
  const scPatches = new Map<string, CellPatch>()
  const weeksUpTo = sorted.filter((w) => w.weekStart <= weekStart)
  weeksUpTo.forEach((w, idx) => {
    const r = 26 + idx
    const isSelected = w.weekStart === weekStart
    const wEnd = addDays(w.weekStart, 6)
    scPatches.set(`B${r}`, { kind: 'number', value: w.weekNo })
    scPatches.set(`C${r}`, { kind: 'number', value: excelSerial(wEnd) })
    if (!isSelected && w.actualPct !== null) {
      scPatches.set(`D${r}`, { kind: 'number', value: w.actualPct })
    } else if (isSelected && w.actualPct !== null) {
      scPatches.set(`D${r}`, { kind: 'number', value: w.actualPct })
    }
    if (w.plannedPct !== null) {
      scPatches.set(`F${r}`, { kind: 'number', value: w.plannedPct })
    } else {
      scPatches.set(`F${r}`, { kind: 'empty' })
    }
  })
  applySheet('S-CURVE', scPatches)

  // 5. Force full calculation on open, move Common Work right after Design Stage, & clear cached values
  if (paths.has('OVERALL SITE PROGRESS')) {
    applySheet('OVERALL SITE PROGRESS', new Map())
  }
  if (files['xl/workbook.xml']) {
    let wbXml = strFromU8(files['xl/workbook.xml']!)
    if (/<calcPr\b/.test(wbXml)) {
      wbXml = wbXml.replace(/<calcPr\b([^>]*?)\/>/, (_m, a: string) => {
        const cleaned = a.replace(/\sfullCalcOnLoad="[^"]*"/g, '')
        return `<calcPr${cleaned} fullCalcOnLoad="1"/>`
      })
    } else {
      wbXml = wbXml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
    }
    wbXml = moveSheetAfter(wbXml, 'Common Work', 'Design Stage')
    files['xl/workbook.xml'] = strToU8(wbXml)
  }

  // Strip any dangling <drawing r:id="..."/> tags whose relationship/target is missing (prevents Excel repair prompts)
  stripDanglingSheetDrawings(files)

  // Drop calcChain.xml and its Content_Types / workbook rels entries so Excel rebuilds the dependency graph cleanly
  dropCalcChain(files)

  const outZip: Zippable = {}
  for (const [k, v] of Object.entries(files)) {
    const ext = k.split('.').pop()?.toLowerCase() ?? ''
    const storeOnly = ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)
    outZip[k] = storeOnly ? [v, { level: 0 }] : v
  }

  return {
    bytes: zipSync(outZip, { level: 6 }),
    sheetsUpdated,
    cellsWritten,
  }
}

/* -------------------------------------------------------------------------
 * Standalone fresh XLSX builder (all 12 yellow sheets + OVERALL SITE PROGRESS)
 * so the team can export anytime without needing a template file on disk.
 * ------------------------------------------------------------------------- */

type FreshCell =
  | { t: 's'; v: string; s?: number }
  | { t: 'n'; v: number; s?: number }
  | { t: 'f'; f: string; s?: number }

interface FreshSheet {
  name: string
  yellow: boolean
  cols?: number[]
  rows: (FreshCell | null)[][]
}

function buildWorksheetXml(sheet: FreshSheet): string {
  const tabColor = sheet.yellow ? '<sheetPr><tabColor rgb="FFFFFF00"/></sheetPr>' : ''
  const colsXml = sheet.cols
    ? `<cols>${sheet.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : ''
  const rowsXml = sheet.rows
    .map((cells, rIdx) => {
      const r = rIdx + 1
      const cXml = cells
        .map((cell, cIdx) => {
          if (!cell) return ''
          const ref = `${colLetter(cIdx + 1)}${r}`
          const s = cell.s ? ` s="${cell.s}"` : ''
          if (cell.t === 's') {
            return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.v)}</t></is></c>`
          }
          if (cell.t === 'f') {
            return `<c r="${ref}"${s}><f>${escapeXml(cell.f)}</f></c>`
          }
          return `<c r="${ref}"${s}><v>${cell.v}</v></c>`
        })
        .join('')
      return cXml ? `<row r="${r}">${cXml}</row>` : ''
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${tabColor}
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`
}

export function generateSiteWorkbook(
  tracker: SiteTracker,
  weeks: readonly SiteWeek[],
  weekStart: string,
): Uint8Array {
  const sorted = sortWeeks(weeks)
  const week = sorted.find((w) => w.weekStart === weekStart)
  if (!week) throw new Error('Selected reporting week was not found.')
  const prevWeek = previousWeekOf(sorted, weekStart)
  const calc = calcOverall(tracker.structure, tracker.info, week, prevWeek)
  const dates = calcContractualDates(tracker.info, weekStart)
  const mp = calcManpower(week.manpower, weekStart)
  const slideLines = buildSlidePreview(week.keyWorks, week.nextWeekPlan)
  const weekEnd = addDays(weekStart, 6)

  // Styles: 0=default, 1=bold title, 2=header fill, 3=pct (0.0%), 4=bold pct, 5=date (dd-mmm-yy), 6=bold
  const S_TITLE = 1
  const S_HEAD = 2
  const S_PCT = 3
  const S_BOLD_PCT = 4
  const S_DATE = 5
  const S_BOLD = 6

  const sheets: FreshSheet[] = []

  // 1. EXECUTIVE SUMMARY
  const esRows: (FreshCell | null)[][] = [
    [{ t: 's', v: 'On-site Progress Tracking', s: S_TITLE }],
    [{ t: 's', v: 'Project:', s: S_BOLD }, { t: 's', v: tracker.info.projectTitle }],
    [{ t: 's', v: 'Update:', s: S_BOLD }, { t: 'n', v: excelSerial(weekEnd), s: S_DATE }],
    [],
    [{ t: 's', v: 'Table 1: Basic Project Information', s: S_BOLD }],
    [{ t: 's', v: 'No', s: S_HEAD }, { t: 's', v: 'Title', s: S_HEAD }, { t: 's', v: 'Content', s: S_HEAD }],
    [{ t: 'n', v: 1 }, { t: 's', v: 'Project Title' }, { t: 's', v: tracker.info.projectTitle }],
    [{ t: 'n', v: 2 }, { t: 's', v: 'Location' }, { t: 's', v: tracker.info.location }],
    [{ t: 'n', v: 3 }, { t: 's', v: 'Architect / ID Designer' }, { t: 's', v: tracker.info.architect }],
    [{ t: 'n', v: 4 }, { t: 's', v: 'Main Contractor' }, { t: 's', v: tracker.info.contractor }],
    [{ t: 'n', v: 5 }, { t: 's', v: 'Scope of Works' }, { t: 's', v: tracker.info.scope }],
    [{ t: 'n', v: 6 }, { t: 's', v: 'Work Areas' }, { t: 's', v: tracker.info.workAreas }],
    [],
    [{ t: 's', v: 'Table 2: Contractual Construction Date', s: S_BOLD }],
    [
      { t: 's', v: 'Commence Date', s: S_HEAD },
      { t: 's', v: 'Completion Date', s: S_HEAD },
      { t: 's', v: 'Project Duration (Days)', s: S_HEAD },
      { t: 's', v: 'Elapsed Duration (Days)', s: S_HEAD },
      { t: 's', v: 'Remaining Duration (Days)', s: S_HEAD },
      { t: 's', v: '% Elapsed', s: S_HEAD },
    ],
    [
      dates.commenceDate ? { t: 'n', v: excelSerial(dates.commenceDate), s: S_DATE } : { t: 's', v: 'TBC' },
      dates.completionDate ? { t: 'n', v: excelSerial(dates.completionDate), s: S_DATE } : { t: 's', v: 'TBC' },
      dates.projectDuration !== null ? { t: 'n', v: dates.projectDuration } : { t: 's', v: 'TBC' },
      dates.elapsedDuration !== null ? { t: 'n', v: dates.elapsedDuration } : { t: 's', v: 'TBC' },
      dates.remainingDuration !== null ? { t: 'n', v: dates.remainingDuration } : { t: 's', v: 'TBC' },
      dates.elapsedPct !== null ? { t: 'n', v: dates.elapsedPct, s: S_PCT } : { t: 's', v: 'TBC' },
    ],
    [],
    [{ t: 's', v: 'Table 3: Construction Progress Variance Analysis', s: S_BOLD }],
    [
      { t: 's', v: 'Planned Progress', s: S_HEAD },
      { t: 's', v: 'Actual Progress', s: S_HEAD },
      { t: 's', v: 'Variance', s: S_HEAD },
      { t: 's', v: 'Progress This Week', s: S_HEAD },
      { t: 's', v: 'Cum. Progress Last Week', s: S_HEAD },
      { t: 's', v: 'Remark', s: S_HEAD },
    ],
    [
      week.plannedPct !== null ? { t: 'n', v: week.plannedPct, s: S_PCT } : { t: 's', v: 'TBC' },
      { t: 'n', v: calc.overall, s: S_BOLD_PCT },
      week.plannedPct !== null ? { t: 'n', v: calc.overall - week.plannedPct, s: S_PCT } : { t: 's', v: 'TBC' },
      { t: 'n', v: calc.delta, s: S_PCT },
      { t: 'n', v: calc.overallPrev, s: S_PCT },
      { t: 's', v: week.plannedPct !== null ? (calc.overall >= week.plannedPct ? 'On / ahead of plan' : 'Behind plan') : 'No baseline yet' },
    ],
    [],
    [{ t: 's', v: 'Table 4: Report Information', s: S_BOLD }],
    [
      { t: 's', v: 'Report No.', s: S_HEAD },
      { t: 's', v: 'Week Start', s: S_HEAD },
      { t: 's', v: 'Week End', s: S_HEAD },
      { t: 's', v: 'Prepared by', s: S_HEAD },
      { t: 's', v: 'Checked by', s: S_HEAD },
      { t: 's', v: 'Approved by', s: S_HEAD },
    ],
    [
      { t: 's', v: week.reportNo },
      { t: 'n', v: excelSerial(weekStart), s: S_DATE },
      { t: 'n', v: excelSerial(weekEnd), s: S_DATE },
      { t: 's', v: tracker.info.preparedBy },
      { t: 's', v: tracker.info.checkedBy },
      { t: 's', v: tracker.info.approvedBy },
    ],
    [],
    [{ t: 's', v: 'KEY WORKS THIS WEEK', s: S_HEAD }, { t: 's', v: 'NEXT WEEK PLAN', s: S_HEAD }, { t: 's', v: 'Slide 2 Link Preview', s: S_HEAD }],
  ]
  const maxBullets = Math.max(6, slideLines.length)
  for (let i = 0; i < maxBullets; i++) {
    esRows.push([
      week.keyWorks[i] ? { t: 's', v: week.keyWorks[i]! } : null,
      week.nextWeekPlan[i] ? { t: 's', v: week.nextWeekPlan[i]! } : null,
      slideLines[i] ? { t: 's', v: slideLines[i]! } : null,
    ])
  }
  sheets.push({ name: 'EXECUTIVE SUMMARY', yellow: true, cols: [28, 36, 44, 22, 22, 20], rows: esRows })

  // 2. All Floor & Stage sheets (with Common Work placed immediately to the right of Design Stage)
  const orderedFloors = [...calc.floors]
  const commonIdx = orderedFloors.findIndex((f) => f.sheetName === 'Common Work')
  const designIdx = orderedFloors.findIndex((f) => f.sheetName === 'Design Stage')
  if (commonIdx >= 0 && designIdx >= 0 && commonIdx !== designIdx + 1) {
    const [common] = orderedFloors.splice(commonIdx, 1)
    const nextDesignIdx = orderedFloors.findIndex((f) => f.sheetName === 'Design Stage')
    orderedFloors.splice(nextDesignIdx + 1, 0, common!)
  }
  for (const fl of orderedFloors) {
    const rows: (FreshCell | null)[][] = [
      [{ t: 's', v: 'On-site Progress Tracking', s: S_TITLE }],
      [{ t: 's', v: `Project: ${tracker.info.projectTitle}` }],
      [{ t: 's', v: `Update: ${weekStart} – ${weekEnd}` }],
      [],
      [{ t: 's', v: `Summary Work Progress — ${fl.sheetName}`, s: S_BOLD }, null, { t: 'n', v: fl.curr, s: S_BOLD_PCT }, null, null, { t: 'n', v: fl.weightSum, s: S_BOLD_PCT }],
      [
        { t: 's', v: 'Category', s: S_HEAD },
        { t: 's', v: 'Work Activities', s: S_HEAD },
        { t: 's', v: 'Last Week', s: S_HEAD },
        { t: 's', v: 'This Week', s: S_HEAD },
        { t: 's', v: 'Accumulate', s: S_HEAD },
        { t: 's', v: 'Weight', s: S_HEAD },
      ],
    ]
    for (const cat of fl.categories) {
      rows.push([
        { t: 's', v: cat.name, s: S_BOLD },
        null,
        { t: 'n', v: cat.prev, s: S_BOLD_PCT },
        { t: 'n', v: cat.delta, s: S_BOLD_PCT },
        { t: 'n', v: cat.curr, s: S_BOLD_PCT },
        { t: 'n', v: cat.weight, s: S_BOLD_PCT },
      ])
      for (const sub of cat.subgroups) {
        rows.push([
          { t: 's', v: `  ${sub.name}`, s: S_BOLD },
          null,
          { t: 'n', v: sub.prev, s: S_PCT },
          { t: 'n', v: sub.delta, s: S_PCT },
          { t: 'n', v: sub.curr, s: S_PCT },
          null,
        ])
        for (const a of sub.activities) {
          const r = rows.length + 1
          rows.push([
            null,
            { t: 's', v: a.name },
            a.prev !== null ? { t: 'n', v: a.prev, s: S_PCT } : null,
            { t: 'f', f: `E${r}-C${r}`, s: S_PCT },
            a.curr !== null ? { t: 'n', v: a.curr, s: S_PCT } : null,
            null,
          ])
        }
      }
      for (const a of cat.activities) {
        const r = rows.length + 1
        const isDesign = cat.stage === 'design'
        rows.push([
          null,
          { t: 's', v: a.name },
          a.prev !== null ? { t: 'n', v: a.prev, s: S_PCT } : isDesign ? null : { t: 'n', v: 0, s: S_PCT },
          { t: 'f', f: isDesign ? `IF(E${r}="","",E${r}-N(C${r}))` : `E${r}-C${r}`, s: S_PCT },
          a.curr !== null ? { t: 'n', v: a.curr, s: S_PCT } : isDesign ? null : { t: 'n', v: 0, s: S_PCT },
          null,
        ])
      }
    }
    sheets.push({ name: fl.sheetName, yellow: true, cols: [22, 46, 13, 13, 13, 11], rows })
  }

  // 3. MANPOWER
  const mpRows: (FreshCell | null)[][] = [
    [{ t: 's', v: 'On-site Progress Tracking', s: S_TITLE }],
    [{ t: 's', v: `Project: ${tracker.info.projectTitle}` }],
    [{ t: 's', v: `Update: ${weekStart} – ${weekEnd}` }],
    [],
    [{ t: 's', v: 'Manpower On Site (Headcount Per Day)', s: S_BOLD }],
    [
      { t: 's', v: 'Trade / Company', s: S_HEAD },
      ...mp.dates.map((d) => ({ t: 'n' as const, v: excelSerial(d), s: S_DATE })),
      { t: 's', v: 'Total', s: S_HEAD },
      { t: 's', v: 'Remark', s: S_HEAD },
    ],
  ]
  const firstMpRow = mpRows.length + 1
  for (const row of week.manpower) {
    const r = mpRows.length + 1
    mpRows.push([
      { t: 's', v: row.trade },
      ...row.days.map((d) => (typeof d === 'number' && Number.isFinite(d) ? { t: 'n' as const, v: d } : null)),
      { t: 'f', f: `SUM(B${r}:H${r})`, s: S_BOLD },
      row.remark ? { t: 's', v: row.remark } : null,
    ])
  }
  const lastMpRow = mpRows.length
  const hasMpRows = lastMpRow >= firstMpRow
  mpRows.push([
    { t: 's', v: 'TOTAL', s: S_BOLD },
    ...[0, 1, 2, 3, 4, 5, 6].map((i) =>
      hasMpRows
        ? {
            t: 'f' as const,
            f: `SUM(${colLetter(2 + i)}${firstMpRow}:${colLetter(2 + i)}${lastMpRow})`,
            s: S_BOLD,
          }
        : { t: 'n' as const, v: 0, s: S_BOLD },
    ),
    hasMpRows
      ? { t: 'f', f: `SUM(I${firstMpRow}:I${lastMpRow})`, s: S_BOLD }
      : { t: 'n', v: 0, s: S_BOLD },
    null,
  ])
  sheets.push({ name: 'MANPOWER', yellow: true, cols: [24, 11, 11, 11, 11, 11, 11, 11, 10, 24], rows: mpRows })

  // 4. S-CURVE
  const scRows: (FreshCell | null)[][] = [
    [{ t: 's', v: 'S-Curve (Weekly Record)', s: S_TITLE }],
    [{ t: 's', v: `Project: ${tracker.info.projectTitle}` }],
    [],
    [
      { t: 's', v: 'Week', s: S_HEAD },
      { t: 's', v: 'Week ending', s: S_HEAD },
      { t: 's', v: 'Cum. actual %', s: S_HEAD },
      { t: 's', v: 'Weekly actual %', s: S_HEAD },
      { t: 's', v: 'Cum. planned %', s: S_HEAD },
      { t: 's', v: 'Variance', s: S_HEAD },
    ],
  ]
  sorted.forEach((w, idx) => {
    const actual = w.actualPct ?? 0
    const prevAct = idx > 0 ? (sorted[idx - 1]!.actualPct ?? 0) : 0
    scRows.push([
      { t: 'n', v: w.weekNo },
      { t: 'n', v: excelSerial(addDays(w.weekStart, 6)), s: S_DATE },
      { t: 'n', v: actual, s: S_PCT },
      { t: 'n', v: actual - prevAct, s: S_PCT },
      w.plannedPct !== null ? { t: 'n', v: w.plannedPct, s: S_PCT } : null,
      w.plannedPct !== null ? { t: 'n', v: actual - w.plannedPct, s: S_PCT } : null,
    ])
  })
  sheets.push({ name: 'S-CURVE', yellow: true, cols: [10, 14, 15, 16, 15, 13], rows: scRows })

  // Assemble minimal valid OOXML package
  const files: Zippable = {}
  const overrides: string[] = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  ]
  const wbSheets: string[] = []
  const wbRels: string[] = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  ]

  sheets.forEach((sh, i) => {
    const idx = i + 1
    const part = `xl/worksheets/sheet${idx}.xml`
    files[part] = strToU8(buildWorksheetXml(sh))
    overrides.push(`<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    wbSheets.push(`<sheet name="${escapeXml(sh.name)}" sheetId="${idx}" r:id="rId${idx}"/>`)
    wbRels.push(`<Relationship Id="rId${idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx}.xml"/>`)
  })

  files['[Content_Types].xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${overrides.join('\n  ')}
</Types>`)

  files['_rels/.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`)

  files['xl/workbook.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheets.join('')}</sheets>
  <calcPr fullCalcOnLoad="1"/>
</workbook>`)

  files['xl/_rels/workbook.xml.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels.join('\n  ')}
</Relationships>`)

  files['xl/styles.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="dd-mmm-yy"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="14"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF2FC"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="10" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`)

  return zipSync(files, { level: 6 })
}

export function siteWorkbookFilename(reportNo: string, weekStart: string): string {
  const safe = (reportNo || 'WK').replace(/[^A-Za-z0-9_-]+/g, '_')
  return `Chamkarmon_Site_Progress_Tracking_${safe}_${weekStart}.xlsx`
}
