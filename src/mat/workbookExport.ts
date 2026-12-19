import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { effective, effectiveCol } from './formulas'
import { procurementOf, sheetPercentages } from './stage'
import type { ProcStage } from './stage'
import { findColumns } from './workbookColumns'
import type { Role } from './workbookColumns'
import { PCT_CELLS, QTY_CELLS } from './types'
import type { EditableColKey, MatItem, Pkg, Team } from './types'

/**
 * Writes what people changed in the app back into the package's material workbook (D-60; Chamkarmon's Material Master, D-152). Only the cells the app holds
 * a value for are touched: overridden columns and quantities (`edits`), the latest Purchase and PM notes, and Last updated
 * on the rows that changed. Every other cell, style, picture, row, column and sheet is copied through as it was, so the
 * file is still the team's workbook and imports again cleanly.
 *
 * Materials and sections added in the app have no row when the workbook was imported, so they are inserted after the
 * nearest preceding material, with the workbook's formulas, merges, pictures and references moved down to make room.
 *
 * Rows are matched by the code and description the workbook had when it was imported, so rows inserted above a material
 * since then do not send its values to the wrong line. A material the workbook no longer has is reported, not guessed.
 */
export interface ExportResult {
  bytes: Uint8Array
  /** Cells written with a new value. */
  cells: number
  /** Materials with at least one cell written. */
  materials: number
  /** Materials with changes that the workbook has no row for, as "BP04 ID Material · J08 Service station". */
  notFound: string[]
  /** Materials whose photos changed in the app: pictures are not written into the workbook. */
  photos: number
  /** Materials added in the app and inserted as new workbook rows. */
  added?: number
}

/**
 * Where a package's materials sit in its workbook. The BP workbooks: "ID Material" and "MEP Material", headers in rows 6 and 7,
 * materials from row 9, the package printed in the title block ("PACKAGE : BP04"). Chamkarmon: the "Material Master" sheet of
 * the Material and Joinery Tracker, headers in rows 7 and 8, materials from row 10, "CHAMKARMON" in the project name.
 */
interface Layout { sheets: { key: 'id' | 'mep'; title: string }[]; groupRow: number; firstRow: number }
const BP_LAYOUT: Layout = { sheets: [{ key: 'id', title: 'ID Material' }, { key: 'mep', title: 'MEP Material' }], groupRow: 6, firstRow: 9 }
const MASTER_LAYOUT: Layout = { sheets: [{ key: 'id', title: 'Material Master' }], groupRow: 7, firstRow: 10 }
export const workbookLayout = (pkg: Pkg) => pkg === 'chamkarmon' ? MASTER_LAYOUT : BP_LAYOUT
/** The workbook's "Procurement Status" wording (its Lists sheet) for each procurement stage. Partly on site is still shipping. */
const PROC_STATUS: Record<ProcStage, string> = {
  none: 'Not Yet PO', ordered: 'Placed Order', production: 'Production in Progress', waiting: 'Waiting for Shipment',
  shipping: 'Shipping on the Way', partial: 'Shipping on the Way', onsite: 'Arrived WH & Site',
}
const ATTR = (name: string) => new RegExp(`\\s${name}="([^"]*)"`)
const attr = (tag: string, name: string) => ATTR(name).exec(tag)?.[1]
const decode = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&')
/** Escapes for XML text, dropping the control characters XML 1.0 cannot hold (they make Excel offer to repair the file). */
// oxlint-disable-next-line no-control-regex -- matching those characters is the point.
const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()
const ISO = /^\d{4}-\d{2}-\d{2}$/
/** Excel's serial day number for a calendar date (1900 date system). */
export const excelSerial = (iso: string) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5
export const columnNumber = (column: string) => [...column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
const columnLetter = (n: number) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }

const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
interface Cell { ref: string; column: string; row: number; attrs: string; inner: string; text: string }

/** The text of a string item or inline string: its runs joined, phonetic guides (`<rPh>`) left out, `<t/>` read as empty. */
export function runText(xml: string) {
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<t\b[^>]*\/>/g, '')
  return decode([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))
}
function sharedStrings(files: Record<string, Uint8Array>) {
  const part = files['xl/sharedStrings.xml']
  if (!part) return [] as string[]
  return [...strFromU8(part).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => runText(m[1] ?? ''))
}
function cellText(attrs: string, inner: string, strings: string[]) {
  const type = attr(attrs, 't'), value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
  if (type === 's') return value === undefined ? '' : strings[Number(value)] ?? ''
  if (type === 'inlineStr') return runText(inner)
  return value === undefined ? '' : decode(value)
}
function readCells(xml: string, strings: string[]) {
  const cells = new Map<string, Cell>()
  for (const m of xml.matchAll(CELL)) {
    const attrs = m[1]!, ref = attr(attrs, 'r')
    if (!ref) continue
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(ref) ?? []
    if (!column) continue
    cells.set(ref, { ref, column, row: Number(row), attrs, inner: m[2] ?? '', text: cellText(attrs, m[2] ?? '', strings) })
  }
  return cells
}
function readRows(xml: string) {
  const rows = new Map<number, { attrs: string; inner: string }>()
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(m[1]!, 'r'))
    if (Number.isFinite(r)) rows.set(r, { attrs: m[1]!, inner: m[2] ?? '' })
  }
  return rows
}
function readMerges(xml: string) {
  return [...xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map((m) => ({ c1: columnNumber(m[1]!), r1: Number(m[2]), c2: columnNumber(m[3]!), r2: Number(m[4]) }))
}

/**
 * Moves every relative reference in a formula by the given rows and columns. Text in double quotes and quoted sheet names
 * are left alone, and a sheet name such as `BP04!` is not read as a cell.
 */
export function shiftFormula(formula: string, rows: number, columns: number) {
  return formula.replace(/("[^"]*"|'[^']*')|(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_!])/g,
    (whole: string, quoted: string | undefined, colAbs: string, col: string, rowAbs: string, row: string) => quoted ? whole
      : `${colAbs}${colAbs ? col : columnLetter(columnNumber(col) + columns)}${rowAbs}${rowAbs ? row : Number(row) + rows}`)
}

/** A formula token: a sheet-qualified or bare cell reference, or a double-quoted string (left alone). */
const REF_TOKEN = /(?<![A-Za-z0-9_.])(?:((?:'(?:[^']|'')*'|[A-Za-z_\\][A-Za-z0-9_.]*)!))?(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\dA-Za-z_(])|("(?:[^"]|"")*")/g
const unquoteSheet = (prefix: string) => {
  const name = prefix.slice(0, -1)
  const quoted = /^'(.*)'$/.exec(name)
  return quoted ? quoted[1]!.replace(/''/g, "'") : name
}
/**
 * Shifts cell references in a formula down for rows inserted at `at` (1-based): every reference whose row is at or below
 * the insertion point (absolute rows too, as Excel does). Unqualified references move only on the sheet itself; qualified
 * ones move only when they name `sheetTitle`. Quoted text is untouched.
 */
function shiftRowRefs(formula: string, at: number, count: number, sheetTitle: string, sameSheet: boolean) {
  let out = '', last = 0, prevEnd = -1, prevMatched = false
  for (const m of formula.matchAll(REF_TOKEN)) {
    const start = m.index!
    const [, prefix, colAbs, col, rowAbs, row, quoted] = m as unknown as [string, string | undefined, string, string, string, string, string | undefined]
    out += formula.slice(last, start)
    last = start + m[0].length
    if (quoted !== undefined) {
      out += m[0]
      prevMatched = false
      continue
    }
    // The second endpoint of a range (`Sheet!Y10:Y20`) carries no sheet prefix; it belongs to the range's sheet.
    const continuesRange: boolean = prevMatched && prevEnd <= start && /^\s*:\s*$/.test(formula.slice(prevEnd, start))
    const matched: boolean = prefix !== undefined ? norm(unquoteSheet(prefix)) === norm(sheetTitle) : sameSheet || continuesRange
    if (matched && Number(row) >= at) out += `${prefix ?? ''}${colAbs}${col}${rowAbs}${Number(row) + count}`
    else out += m[0]
    prevEnd = start + m[0].length
    prevMatched = matched
  }
  return out + formula.slice(last)
}
/** Shifts every A1 reference in a single range or a space-separated list of ranges (`sqref`). */
function shiftRanges(ref: string, at: number, count: number) {
  return ref.split(/(\s+)/).map((part) => part.split(':').map((end) => {
    const m = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(end)
    if (!m) return end
    const n = Number(m[4])
    return n >= at ? `${m[1]}${m[2]}${m[3]}${n + count}` : end
  }).join(':')).join('')
}

/**
 * Shifts everything on a sheet that points at rows >= `at` down by `count`. On the sheet itself that is rows, cells,
 * merges, filters, validations, hyperlinks, breaks and its formulas; on other sheets only formulas that name it.
 */
function shiftSheetXml(xml: string, at: number, count: number, sheetTitle: string, sameSheet: boolean) {
  if (sameSheet) {
    xml = xml.replace(/(<row\b[^>]*?\br=")(\d+)(")/g, (w, p: string, n: string, q: string) => Number(n) >= at ? `${p}${Number(n) + count}${q}` : w)
    xml = xml.replace(/(<row\b[^>]*?)\sspans="[^"]*"/g, '$1')
    xml = xml.replace(/(<c\b[^>]*?\br=")([A-Z]+)(\d+)(")/g, (w, p: string, col: string, n: string, q: string) => Number(n) >= at ? `${p}${col}${Number(n) + count}${q}` : w)
    xml = xml.replace(/(<mergeCell\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<conditionalFormatting\b[^>]*\bsqref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<dataValidation\b[^>]*\bsqref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<hyperlink\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<autoFilter\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<dimension\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
    xml = xml.replace(/(<brk\b[^>]*\bid=")(\d+)(")/g, (w, p: string, n: string, q: string) => Number(n) >= at ? `${p}${Number(n) + count}${q}` : w)
  }
  xml = xml.replace(/<(formula|formula1|formula2)\b([^>]*)>([\s\S]*?)<\/\1>/g, (_w, tag: string, attrs: string, text: string) => `<${tag}${attrs}>${shiftRowRefs(text, at, count, sheetTitle, sameSheet)}</${tag}>`)
  return xml.replace(/<f\b([^>]*?)(\/>|>([\s\S]*?)<\/f>)/g, (_whole, attrs: string, end: string, text: string | undefined) => {
    let a = attrs
    if (sameSheet && /\bref="/.test(a)) a = a.replace(/\bref="([^"]*)"/, (_w, ref: string) => `ref="${shiftRanges(ref, at, count)}"`)
    if (end === '/>') return `<f${a}/>`
    return `<f${a}>${shiftRowRefs(text ?? '', at, count, sheetTitle, sameSheet)}</f>`
  })
}

function sheetRelsPath(sheetPart: string) {
  const slash = sheetPart.lastIndexOf('/')
  return `${sheetPart.slice(0, slash)}/_rels/${sheetPart.slice(slash + 1)}.rels`
}
function resolveTarget(baseDir: string, target: string) {
  const full = target.startsWith('/') ? target.slice(1) : `${baseDir}/${target}`
  const out: string[] = []
  for (const seg of full.split('/')) {
    if (seg === '..') out.pop()
    else if (seg && seg !== '.') out.push(seg)
  }
  return out.join('/')
}
interface Book { files: Record<string, Uint8Array>; parts: Map<string, string>; sheetPart: string; sheetTitle: string }

/** Inserts `rowsXml` before sheet row `at` and moves everything pointing at row `at` or below down by `count`. */
function insertRows(book: Book, at: number, count: number, rowsXml: string) {
  const files = book.files
  const before = strFromU8(files[book.sheetPart]!)
  let xml = shiftSheetXml(before, at, count, book.sheetTitle, true)
  xml = insertRowXmlAt(xml, at, rowsXml)
  files[book.sheetPart] = strToU8(xml)

  for (const part of book.parts.values()) {
    if (part === book.sheetPart || !files[part]) continue
    const other = strFromU8(files[part]!)
    const shifted = shiftSheetXml(other, at, count, book.sheetTitle, false)
    if (shifted !== other) files[part] = strToU8(shifted)
  }
  const wb = files['xl/workbook.xml']
  if (wb) {
    const text = strFromU8(wb)
    const shifted = text.replace(/(<definedName\b[^>]*>)([\s\S]*?)(<\/definedName>)/g, (_w, o: string, t: string, c: string) => o + shiftRowRefs(t, at, count, book.sheetTitle, false) + c)
    if (shifted !== text) files['xl/workbook.xml'] = strToU8(shifted)
  }
  const relsPath = sheetRelsPath(book.sheetPart)
  const rels = files[relsPath]
  if (rels) {
    const baseDir = book.sheetPart.slice(0, book.sheetPart.lastIndexOf('/'))
    for (const m of strFromU8(rels).matchAll(/<Relationship\b[^>]*>/g)) {
      const type = attr(m[0], 'Type') ?? '', target = attr(m[0], 'Target') ?? ''
      const part = resolveTarget(baseDir, target), data = files[part]
      if (!data) continue
      const text = strFromU8(data)
      let shifted = text
      if (type.endsWith('/drawing')) {
        shifted = text.replace(/(<xdr:row>)(\d+)(<\/xdr:row>)/g, (w, p: string, n: string, q: string) => Number(n) >= at - 1 ? `${p}${Number(n) + count}${q}` : w)
      } else if (type.endsWith('/vmlDrawing')) {
        shifted = text
          .replace(/(<x:Row>)(\d+)(<\/x:Row>)/g, (w, p: string, n: string, q: string) => Number(n) >= at - 1 ? `${p}${Number(n) + count}${q}` : w)
          .replace(/(<x:Anchor>)([\s\S]*?)(<\/x:Anchor>)/g, (_w, p: string, body: string, q: string) => p + body.split(',').map((part2, i) => {
            if (i !== 2 && i !== 6) return part2
            const n = Number(part2.trim())
            return Number.isFinite(n) && n >= at - 1 ? part2.replace(part2.trim(), String(n + count)) : part2
          }).join(',') + q)
      } else if (type.endsWith('/comments')) {
        shifted = text.replace(/(<comment\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
      } else if (type.endsWith('/table')) {
        shifted = text
          .replace(/(<table\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
          .replace(/(<autoFilter\b[^>]*\bref=")([^"]*)(")/g, (_w, p: string, ref: string, q: string) => p + shiftRanges(ref, at, count) + q)
      }
      if (shifted !== text) files[part] = strToU8(shifted)
    }
  }
}

function insertRowXmlAt(xml: string, at: number, rowsXml: string) {
  const open = xml.indexOf('<sheetData')
  if (open < 0) return xml
  const openEnd = xml.indexOf('>', open)
  if (openEnd < 0) return xml
  if (xml.slice(open, openEnd + 1).endsWith('/>')) {
    return xml.slice(0, open) + `<sheetData>${rowsXml}</sheetData>` + xml.slice(openEnd + 1)
  }
  let idx = xml.indexOf('</sheetData>')
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>[\s\S]*?<\/row>)/g)) {
    const r = Number(attr(m[1]!, 'r'))
    if (Number.isFinite(r) && r >= at) { idx = m.index!; break }
  }
  if (idx < 0) return xml
  return xml.slice(0, idx) + rowsXml + xml.slice(idx)
}

/**
 * A shared formula is written once, in its first cell, and the other cells of its range point at it. Before that first cell
 * is overwritten, every cell of the group gets its own copy of the formula, so the rest of the range keeps calculating.
 */
function unshare(xml: string, group: string, master: Cell) {
  const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(master.inner)?.[1] ?? ''
  const origin = { row: master.row, col: columnNumber(master.column) }
  return xml.replace(CELL, (whole, attrs: string, inner: string | undefined) => {
    if (!inner || !/<f\b[^>]*\bt="shared"/.test(inner) || attr(` ${/<f\b([^>]*)/.exec(inner)?.[1] ?? ''}`, 'si') !== group) return whole
    const ref = attr(attrs, 'r')!, [, column, row] = /^([A-Z]+)(\d+)$/.exec(ref)!
    const own = shiftFormula(decode(formula), Number(row) - origin.row, columnNumber(column!) - origin.col)
    return `<c${attrs}>${inner.replace(/<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/, () => `<f>${escapeXml(own)}</f>`)}</c>`
  })
}

const DATE_ROLES: ReadonlySet<Role> = new Set<Role>(['msPlan', 'msActual', 'msApproved', 'ssPlan', 'ssActual', 'ssApproved', 'poPlan', 'poActual', 'arrPlan', 'arrActual', 'lastUpdated'])
type Value = { kind: 'number'; value: number; date?: boolean } | { kind: 'text'; value: string } | { kind: 'empty' }
function valueOf(raw: unknown, role: Role): Value | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'number', value: raw } : null
  if (typeof raw !== 'string') return null
  if (raw === '') return { kind: 'empty' }
  if (ISO.test(raw) && DATE_ROLES.has(role)) return { kind: 'number', value: excelSerial(raw), date: true }
  return { kind: 'text', value: raw }
}

/**
 * Cell styles (`xl/styles.xml` cellXfs). A date written into a cell styled for text ("-/-", "TBC") would show as a serial
 * number, so such a cell gets a copy of its own style with a date format: fill, borders and font stay as they were.
 */
class Styles {
  private xfs: string[]
  private formats = new Map<number, string>()
  private added = new Map<string, number>()
  constructor(private xml: string) {
    this.xfs = [...(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '').matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => m[0])
    for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) this.formats.set(Number(attr(m[0], 'numFmtId')), decode(attr(m[0], 'formatCode') ?? ''))
  }
  formatOf(style: number) { return Number(attr(this.xfs[style] ?? '', 'numFmtId') ?? 0) }
  isDate(format: number) {
    if ((format >= 14 && format <= 22) || (format >= 27 && format <= 36) || (format >= 45 && format <= 47) || (format >= 50 && format <= 58)) return true
    const code = this.formats.get(format)
    return !!code && /[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))
  }
  /** A style index showing dates: `style` itself when it already does, else a copy of it with `format`. */
  dated(style: number, format: number) {
    // A workbook without cell styles keeps the cell as it is rather than point at a style that does not exist.
    if (!this.xfs.length || this.isDate(this.formatOf(style))) return style
    const key = `${style}:${format}`
    if (!this.added.has(key)) {
      const base = this.xfs[style] ?? '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      const copy = base.replace(/\snumFmtId="[^"]*"/, '').replace(/\sapplyNumberFormat="[^"]*"/, '').replace(/^<xf\b/, `<xf numFmtId="${format}" applyNumberFormat="1"`)
      this.added.set(key, this.xfs.length)
      this.xfs.push(copy)
    }
    return this.added.get(key)!
  }
  get changed() { return this.added.size > 0 }
  toXml() {
    return this.xml.replace(/<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/, `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`)
  }
}
function sameValue(cell: Cell | undefined, v: Value) {
  const text = cell?.text ?? ''
  if (v.kind === 'empty') return text === '' && !/<f\b/.test(cell?.inner ?? '')
  if (/<f\b/.test(cell?.inner ?? '')) return false
  if (v.kind === 'number') return text !== '' && !/^(s|str|inlineStr)$/.test(attr(cell?.attrs ?? '', 't') ?? '') && Math.abs(Number(text) - v.value) < 1e-9
  return text === v.value
}
function writeCell(ref: string, attrs: string, v: Value) {
  const kept = attrs.replace(/\s(?:r|t|cm|vm)="[^"]*"/g, '')
  if (v.kind === 'empty') return `<c r="${ref}"${kept}/>`
  if (v.kind === 'number') return `<c r="${ref}"${kept}><v>${v.value}</v></c>`
  return `<c r="${ref}"${kept} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v.value)}</t></is></c>`
}
const stripCellAttrs = (attrs: string) => attrs.replace(/\s(?:r|t|cm|vm)="[^"]*"/g, '')
const stripRowAttrs = (attrs: string) => attrs.replace(/\s(?:r|spans)="[^"]*"/g, '')

/** A note per material and team: the newest non-empty one across all weeks (`…:${team}:${week}`), ISO weeks sorting lexically. */
type LatestNotes = Map<string, Map<Team, { week: string; body: string }>>
function latestRemarks(remarks: Record<string, string>): LatestNotes {
  const out: LatestNotes = new Map()
  for (const [key, raw] of Object.entries(remarks)) {
    const body = raw?.trim()
    if (!body) continue
    const last = key.lastIndexOf(':'), mid = last > 0 ? key.lastIndexOf(':', last - 1) : -1
    if (mid < 0) continue
    const itemId = key.slice(0, mid), team = key.slice(mid + 1, last), week = key.slice(last + 1)
    if ((team !== 'pm' && team !== 'purchase') || !week) continue
    let byTeam = out.get(itemId)
    if (!byTeam) { byTeam = new Map(); out.set(itemId, byTeam) }
    const current = byTeam.get(team)
    if (!current || week > current.week) byTeam.set(team, { week, body })
  }
  return out
}
const noteOf = (latest: LatestNotes, itemId: string, team: Team) => latest.get(itemId)?.get(team)?.body

const COL_ROLES: readonly EditableColKey[] = ['no', 'code', 'description', 'pic', 'bp02', 'location', 'spec', 'brand', 'source', 'unit',
  'msPlan', 'msActual', 'msApproved', 'msStatus', 'ssPlan', 'ssActual', 'ssApproved', 'poPlan', 'poActual', 'arrPlan', 'arrActual']
const isAppRow = (row: MatItem) => row.kind === 'item' ? row.id.includes('-app-') : row.kind === 'section' && row.id.includes('-sec-')

interface BuiltRow { xml: string; kept: Set<Role>; valueCells: number }

function readFormula(inner: string) {
  const m = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner)
  return m ? { attrs: m[1]!, text: m[2] ?? '' } : null
}
function sharedMasters(cells: Map<string, Cell>) {
  const out = new Map<string, { row: number; col: number; formula: string }>()
  for (const c of cells.values()) {
    const f = readFormula(c.inner)
    if (!f || !/\bt="shared"/.test(f.attrs) || !/\bref="/.test(f.attrs) || !f.text.trim()) continue
    const si = attr(` ${f.attrs}`, 'si')
    if (si === undefined) continue
    out.set(si, { row: c.row, col: columnNumber(c.column), formula: decode(f.text) })
  }
  return out
}
function rolesByColumn(columns: Map<Role, string>) {
  const out = new Map<string, Role>()
  for (const [role, column] of columns) if (!out.has(column)) out.set(column, role)
  return out
}
function formulaForCell(cell: Cell, templateRow: number, newRow: number, masters: Map<string, { row: number; col: number; formula: string }>) {
  const f = readFormula(cell.inner)
  if (!f) return null
  let formula = f.text ? decode(f.text) : ''
  if (/\bt="shared"/.test(f.attrs) && !formula.trim()) {
    const master = masters.get(attr(` ${f.attrs}`, 'si') ?? '')
    formula = master ? shiftFormula(master.formula, templateRow - master.row, columnNumber(cell.column) - master.col) : ''
  }
  return formula ? shiftFormula(formula, newRow - templateRow, 0) : ''
}
function styleFromCells(cells: Map<string, Cell>, column: string, aroundRow: number, FIRST_ROW: number, lastRow: number) {
  for (let d = 0; d <= lastRow - FIRST_ROW + 1; d++) {
    for (const r of d === 0 ? [aroundRow] : [aroundRow - d, aroundRow + d]) {
      if (r < FIRST_ROW || r > lastRow) continue
      const s = attr(cells.get(`${column}${r}`)?.attrs ?? '', 's')
      if (s !== undefined) return ` s="${s}"`
    }
  }
  return ''
}

function buildItemRow(item: MatItem, at: number, cells: Map<string, Cell>, rows: Map<number, { attrs: string; inner: string }>,
  columns: Map<Role, string>, masters: Map<string, { row: number; col: number; formula: string }>,
  insertedRows: Set<number>, FIRST_ROW: number, lastRow: number): BuiltRow {
  const codeCol = columns.get('code')
  const hasMaterialCode = (r: number) => codeCol ? (cells.get(`${codeCol}${r}`)?.text ?? '').trim() !== '' : false
  let templateRow: number | null = null
  for (let r = at - 1; r >= FIRST_ROW; r--) if (!insertedRows.has(r) && hasMaterialCode(r)) { templateRow = r; break }
  if (templateRow === null) for (let r = at + 1; r <= lastRow; r++) if (!insertedRows.has(r) && hasMaterialCode(r)) { templateRow = r; break }
  const roleByCol = rolesByColumn(columns)
  const templateCells = [...cells.values()].filter((c) => c.row === templateRow).sort((a, b) => columnNumber(a.column) - columnNumber(b.column))
  const kept = new Set<Role>()
  const content = new Map<string, string>()
  for (const c of templateCells) {
    const f = readFormula(c.inner)
    if (f) {
      const formula = formulaForCell(c, templateRow!, at, masters)
      if (formula) {
        content.set(c.column, `<c r="${c.column}${at}"${stripCellAttrs(c.attrs)}><f>${escapeXml(formula)}</f></c>`)
        const role = roleByCol.get(c.column)
        // The workbook's formula stays unless the app holds a typed value for that cell (a quantity entered when the
        // material was added, or an edit): then the app's value is written over it, so the row reads as it does in the app.
        const typed = role ? (item.data.cells as Record<string, { v?: unknown } | undefined>)[role] : undefined
        const hasTyped = !!typed && 'v' in typed && typed.v !== null && typed.v !== undefined && typed.v !== ''
        if (role && (item.edits as Record<string, unknown>)[role] === undefined && !hasTyped) kept.add(role)
      } else {
        content.set(c.column, `<c r="${c.column}${at}"${stripCellAttrs(c.attrs)}/>`)
      }
    } else {
      content.set(c.column, `<c r="${c.column}${at}"${stripCellAttrs(c.attrs)}/>`)
    }
  }
  let valueCells = 0
  for (const role of ['no', 'code', 'description'] as const) {
    const column = columns.get(role)
    if (!column) continue
    const raw = item.edits[role] !== undefined ? item.edits[role] : item.data.cols[role]
    const v = valueOf(raw, role)
    if (!v || v.kind === 'empty') continue
    const templateAttrs = (templateRow !== null ? cells.get(`${column}${templateRow}`)?.attrs : undefined)
      ?? styleFromCells(cells, column, templateRow ?? at, FIRST_ROW, lastRow)
    const attrs = stripCellAttrs(templateAttrs)
    const ref = `${column}${at}`
    content.set(column, v.kind === 'number'
      ? `<c r="${ref}"${attrs}><v>${v.value}</v></c>`
      : `<c r="${ref}"${attrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v.value)}</t></is></c>`)
    kept.delete(role)
    valueCells++
  }
  const rowAttrs = stripRowAttrs(rows.get(templateRow!)?.attrs ?? '')
  const body = [...content.entries()].sort((a, b) => columnNumber(a[0]) - columnNumber(b[0])).map(([, xml]) => xml).join('')
  return { xml: body ? `<row r="${at}"${rowAttrs}>${body}</row>` : `<row r="${at}"${rowAttrs}/>`, kept, valueCells }
}

function buildSectionRow(section: MatItem, at: number, cells: Map<string, Cell>, rows: Map<number, { attrs: string; inner: string }>,
  columns: Map<Role, string>, insertedRows: Set<number>, floorRow: number): BuiltRow {
  const codeCol = columns.get('code')
  const rowsWithText = new Set<number>()
  for (const c of cells.values()) if (c.text.trim() !== '') rowsWithText.add(c.row)
  let templateRow: number | null = null
  for (let r = at - 1; r >= floorRow; r--) {
    if (insertedRows.has(r)) continue
    if (codeCol && (cells.get(`${codeCol}${r}`)?.text ?? '').trim() !== '') continue
    if (rowsWithText.has(r)) { templateRow = r; break }
  }
  const templateCells = [...cells.values()].filter((c) => c.row === templateRow).sort((a, b) => columnNumber(a.column) - columnNumber(b.column))
  const content = new Map<string, string>()
  for (const c of templateCells) content.set(c.column, `<c r="${c.column}${at}"${stripCellAttrs(c.attrs)}/>`)
  const fallback = templateCells[0] ? attr(templateCells[0].attrs, 's') : undefined
  let valueCells = 0
  for (const role of ['no', 'description'] as const) {
    const column = columns.get(role)
    if (!column) continue
    const raw = effectiveCol(section, role)
    if (raw === null || raw === undefined || String(raw).trim() === '') continue
    const templateCell = templateCells.find((c) => c.column === column)
    const attrs = templateCell ? stripCellAttrs(templateCell.attrs) : fallback !== undefined ? ` s="${fallback}"` : ''
    content.set(column, `<c r="${column}${at}"${attrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(raw))}</t></is></c>`)
    valueCells++
  }
  const rowAttrs = stripRowAttrs(templateRow !== null ? rows.get(templateRow)?.attrs ?? '' : '')
  const body = [...content.entries()].sort((a, b) => columnNumber(a[0]) - columnNumber(b[0])).map(([, xml]) => xml).join('')
  return { xml: body ? `<row r="${at}"${rowAttrs}>${body}</row>` : `<row r="${at}"${rowAttrs}/>`, kept: new Set(), valueCells }
}

/** Inserts or replaces a cell in a row, keeping cells in column order; creates the row if it is missing. */
function putCellInRow(xml: string, rowNum: number, colNum: number, cellXml: string): string {
  const re = new RegExp(`<row\\b([^>]*?\\br="${rowNum}"[^>]*?)(\\/>|>([\\s\\S]*?)<\\/row>)`)
  const m = re.exec(xml)
  if (m) {
    const attrs = m[1]!, inner = m[3] ?? ''
    let pos = inner.length
    for (const cm of inner.matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const col = /^([A-Z]+)/.exec(attr(cm[1]!, 'r') ?? '')?.[1]
      if (col && columnNumber(col) >= colNum) { pos = cm.index!; break }
    }
    return xml.slice(0, m.index) + `<row${attrs}>${inner.slice(0, pos) + cellXml + inner.slice(pos)}</row>` + xml.slice(m.index + m[0].length)
  }
  return insertRowXmlAt(xml, rowNum, `<row r="${rowNum}">${cellXml}</row>`)
}
function addMergeCell(xml: string, ref: string): string {
  const block = /<mergeCells\b([^>]*?)(\/>|>([\s\S]*?)<\/mergeCells>)/
  const m = block.exec(xml)
  if (m) {
    if (m[2] === '/>') return xml.slice(0, m.index) + `<mergeCells${m[1]}><mergeCell ref="${ref}"/></mergeCells>` + xml.slice(m.index + m[0].length)
    const count = Number(attr(` ${m[1]!}`, 'count') ?? 0) + 1
    const attrs = /\bcount="/.test(m[1]!) ? m[1]!.replace(/\bcount="[^"]*"/, `count="${count}"`) : `${m[1]} count="${count}"`
    return xml.slice(0, m.index) + `<mergeCells${attrs}>${m[3] ?? ''}<mergeCell ref="${ref}"/></mergeCells>` + xml.slice(m.index + m[0].length)
  }
  const merge = `<mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`
  const close = xml.indexOf('</sheetData>')
  if (close >= 0) {
    const at = close + '</sheetData>'.length
    return xml.slice(0, at) + merge + xml.slice(at)
  }
  return xml.replace('</worksheet>', `${merge}</worksheet>`)
}
function addColumnToCols(xml: string, at: number): string {
  const existing = /<cols\b[^>]*?(?:\/>|>([\s\S]*?)<\/cols>)/.exec(xml)
  const entries: { min: number; max: number; attrs: string }[] = []
  if (existing) {
    for (const m of (existing[1] ?? '').matchAll(/<col\b([^>]*?)\/>/g)) {
      const min = Number(attr(m[1]!, 'min') ?? 1), max = Number(attr(m[1]!, 'max') ?? min)
      entries.push({ min, max, attrs: m[1]!.replace(/\s(?:min|max)="[^"]*"/g, '') })
    }
  }
  const out: { min: number; max: number; attrs: string }[] = []
  let covered = false
  for (const e of entries) {
    if (e.min <= at && at <= e.max) {
      covered = true
      if (e.min < at) out.push({ min: e.min, max: at - 1, attrs: e.attrs })
      out.push({ min: at, max: at, attrs: ' width="40" customWidth="1"' })
      if (at < e.max) out.push({ min: at + 1, max: e.max, attrs: e.attrs })
    } else out.push(e)
  }
  if (!covered) out.push({ min: at, max: at, attrs: ' width="40" customWidth="1"' })
  out.sort((a, b) => a.min - b.min)
  const cols = `<cols>${out.map((e) => `<col min="${e.min}" max="${e.max}"${e.attrs}/>`).join('')}</cols>`
  if (existing) return xml.slice(0, existing.index) + cols + xml.slice(existing.index + existing[0].length)
  const sheetData = xml.indexOf('<sheetData')
  if (sheetData >= 0) return xml.slice(0, sheetData) + cols + xml.slice(sheetData)
  return xml.replace('</worksheet>', `${cols}</worksheet>`)
}
function extendDimensionCol(xml: string, col: number): string {
  return xml.replace(/(<dimension\b[^>]*\bref=")([^"]*)(")/, (_w, p: string, ref: string, q: string) => {
    const parts = ref.split(':')
    const end = parts[parts.length - 1]!
    const m = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(end)
    if (!m || columnNumber(m[2]!) >= col) return p + ref + q
    const next = `${m[1]}${columnLetter(col)}${m[3]}${m[4]}`
    const out = parts.length === 1 ? `${ref}:${next}` : [...parts.slice(0, -1), next].join(':')
    return p + out + q
  })
}
/** Adds Chamkarmon's "PM Team Remarks" header column (the sheet has no PM column) at the right edge of the headers. */
function addPmColumn(xml: string, cells: Map<string, Cell>, merges: { c1: number; r1: number; c2: number; r2: number }[],
  columns: Map<Role, string>, layout: Layout, headerWidth: number): string {
  const col = headerWidth + 1, letter = columnLetter(col), groupRow = layout.groupRow, subRow = groupRow + 1
  const procCol = columns.get('procRemarks')
  const procHeader = procCol ? cells.get(`${procCol}${groupRow}`) : undefined
  const lastHeader = cells.get(`${columnLetter(headerWidth)}${groupRow}`)
  const style = attr(procHeader?.attrs ?? '', 's') ?? attr(lastHeader?.attrs ?? '', 's')
  const header = `<c r="${letter}${groupRow}"${style !== undefined ? ` s="${style}"` : ''} t="inlineStr"><is><t xml:space="preserve">PM Team Remarks</t></is></c>`
  xml = putCellInRow(xml, groupRow, col, header)
  const mergedLikeNeighbours = merges.some((m) => m.r1 <= groupRow && m.r2 >= subRow && m.c1 === m.c2 && m.c1 <= headerWidth)
  if (mergedLikeNeighbours) xml = addMergeCell(xml, `${letter}${groupRow}:${letter}${subRow}`)
  xml = addColumnToCols(xml, col)
  return extendDimensionCol(xml, col)
}

interface Plan { writes: Map<string, Value>; formulasRemoved: boolean }
type Totals = Omit<ExportResult, 'bytes'> & { formulasRemoved?: boolean }

function planSheet(book: Book, xml: string, strings: string[], rows: MatItem[], latest: LatestNotes, label: string, result: Totals, styles: Styles, layout: Layout): { xml: string; changed: boolean } {
  const FIRST_ROW = layout.firstRow
  let cells = readCells(xml, strings)
  let merges = readMerges(xml)
  let headerWidth = 0
  for (const c of cells.values()) if (c.row <= layout.groupRow + 1) headerWidth = Math.max(headerWidth, columnNumber(c.column))
  let columns = findColumns((col, row) => cells.get(`${columnLetter(col)}${row}`)?.text ?? '', headerWidth, merges, label, layout.groupRow)
  let structural = false
  if (!columns.has('pmRemarks') && rows.some((r) => r.kind === 'item' && !!noteOf(latest, r.id, 'pm'))) {
    xml = addPmColumn(xml, cells, merges, columns, layout, headerWidth)
    book.files[book.sheetPart] = strToU8(xml)
    cells = readCells(xml, strings)
    merges = readMerges(xml)
    headerWidth = 0
    for (const c of cells.values()) if (c.row <= layout.groupRow + 1) headerWidth = Math.max(headerWidth, columnNumber(c.column))
    columns = findColumns((col, row) => cells.get(`${columnLetter(col)}${row}`)?.text ?? '', headerWidth, merges, label, layout.groupRow)
    structural = true
  }
  const identity = (code: string, description: string) => `${norm(code)}|${norm(description)}`
  const maxRow = () => { let m = FIRST_ROW; for (const c of cells.values()) if (c.row > m) m = c.row; return m }
  let lastRow = maxRow()
  const buildRowsByKey = () => {
    const map = new Map<string, number[]>()
    const codeCol = columns.get('code'), descCol = columns.get('description')
    for (let r = FIRST_ROW; r <= lastRow; r++) {
      const key = identity(codeCol ? cells.get(`${codeCol}${r}`)?.text ?? '' : '', descCol ? cells.get(`${descCol}${r}`)?.text ?? '' : '')
      if (key === '|') continue
      const list = map.get(key) ?? []
      list.push(r)
      map.set(key, list)
    }
    return map
  }
  let rowsByKey = buildRowsByKey()

  // Insert app-added materials and sections after the nearest preceding app row that has a workbook row.
  let lastFound: number | null = null
  const rowFor = new Map<string, number>()
  const insertedItems = new Set<string>()
  const insertedRows = new Set<number>()
  const keptFormulas = new Map<string, Set<Role>>()
  const findSectionRow = (row: MatItem): number | null => {
    const no = String(effectiveCol(row, 'no') ?? '').trim()
    const desc = String(effectiveCol(row, 'description') ?? '').trim() || (row.data.note?.map(String).join(' ').trim() ?? '')
    if (!no && !desc) return null
    const cols = [columns.get('no'), columns.get('code'), columns.get('description')].filter((c): c is string => !!c)
    const inCols = (r: number, text: string) => cols.some((c) => norm(cells.get(`${c}${r}`)?.text ?? '') === norm(text))
    // Section and note rows come in sheet order, so look below the last row placed. Material rows carry a "No" too
    // ("2" is both a section and an item), so a named section is matched on its name, and on its number as well when it has one.
    const from = Math.max(FIRST_ROW, (lastFound ?? FIRST_ROW - 1) + 1)
    if (desc) {
      if (no) for (let r = from; r <= lastRow; r++) if (inCols(r, desc) && inCols(r, no)) return r
      for (let r = from; r <= lastRow; r++) if (inCols(r, desc)) return r
      return null
    }
    for (let r = from; r <= lastRow; r++) if (inCols(r, no)) return r
    return null
  }
  const findExisting = (row: MatItem): number | null => {
    if (row.kind !== 'item') return findSectionRow(row)
    const key = identity(String(row.data.cols.code ?? ''), String(row.data.cols.description ?? ''))
    const candidates = rowsByKey.get(key) ?? []
    if (!candidates.length) return null
    return candidates.includes(row.pos) ? row.pos : candidates[0]!
  }
  for (const row of [...rows].sort((a, b) => a.pos - b.pos)) {
    const existing = findExisting(row)
    if (existing !== null) {
      lastFound = existing
      if (row.kind === 'item' && isAppRow(row)) rowFor.set(row.id, existing)
      continue
    }
    if (!isAppRow(row)) continue
    const at = (lastFound ?? FIRST_ROW - 1) + 1
    const currentRows = readRows(xml)
    if (row.kind === 'item') {
      const built = buildItemRow(row, at, cells, currentRows, columns, sharedMasters(cells), insertedRows, FIRST_ROW, lastRow)
      insertRows(book, at, 1, built.xml)
      result.added = (result.added ?? 0) + 1
      result.materials++
      result.cells += built.valueCells
      insertedItems.add(row.id)
      keptFormulas.set(row.id, built.kept)
    } else if (row.kind === 'section') {
      const built = buildSectionRow(row, at, cells, currentRows, columns, insertedRows, Math.max(1, layout.groupRow + 2))
      insertRows(book, at, 1, built.xml)
      result.cells += built.valueCells
    } else continue
    result.formulasRemoved = true
    structural = true
    insertedRows.add(at)
    rowFor.set(row.id, at)
    lastFound = at
    xml = strFromU8(book.files[book.sheetPart]!)
    cells = readCells(xml, strings)
    lastRow = maxRow()
    rowsByKey = buildRowsByKey()
  }
  if (insertedRows.size) xml = strFromU8(book.files[book.sheetPart]!)

  const plan: Plan = { writes: new Map(), formulasRemoved: false }
  const materialRows = new Set([...rowsByKey.values()].flat())
  for (const item of rows) {
    if (item.kind !== 'item') continue
    const isApp = item.id.includes('-app-')
    const isInserted = insertedItems.has(item.id)
    const kept = keptFormulas.get(item.id)
    const keepFormula = (role: Role) => !!kept?.has(role) && (item.edits as Record<string, unknown>)[role] === undefined
    if ('image' in item.edits || 'sample' in item.edits) result.photos++
    const writes = new Map<Role, Value>()
    if (isInserted) {
      for (const key of COL_ROLES) {
        if (!columns.has(key) || keepFormula(key)) continue
        const raw = item.edits[key] !== undefined ? item.edits[key] : item.data.cols[key]
        const v = valueOf(raw, key)
        if (v && v.kind !== 'empty') writes.set(key, v)
      }
      const e = effective(item)
      for (const key of QTY_CELLS) {
        if (!columns.has(key) || keepFormula(key)) continue
        const v = valueOf(e[key], key)
        if (v && v.kind !== 'empty') writes.set(key, v)
      }
      const derived = sheetPercentages(item)
      for (const cell of PCT_CELLS) {
        if (!columns.has(cell) || keepFormula(cell)) continue
        const v = valueOf(derived[cell], cell)
        if (v && v.kind !== 'empty') writes.set(cell, v)
      }
      if (columns.has('procStatus') && !keepFormula('procStatus')) writes.set('procStatus', { kind: 'text', value: PROC_STATUS[procurementOf(item)] })
      if (columns.has('ssStatus') && !keepFormula('ssStatus')) {
        const actual = String(item.edits.ssActual ?? item.data.cols.ssActual ?? '')
        const approved = String(item.edits.ssApproved ?? item.data.cols.ssApproved ?? '')
        if (ISO.test(approved)) writes.set('ssStatus', { kind: 'text', value: 'Approved' })
        else if (ISO.test(actual)) writes.set('ssStatus', { kind: 'text', value: 'Under Review' })
      }
      for (const [team, role] of [['purchase', 'procRemarks'], ['pm', 'pmRemarks']] as [Team, Role][]) {
        const body = noteOf(latest, item.id, team)
        if (body && columns.has(role)) writes.set(role, { kind: 'text', value: body })
      }
    } else {
      for (const [key, raw] of Object.entries(item.edits)) {
        if (key === 'image' || key === 'sample' || key === 'batches' || key === 'mark' || key === 'notYetPo') continue
        const v = valueOf(raw, key as Role)
        if (v && columns.has(key as Role)) writes.set(key as Role, v)
      }
      for (const [team, role] of [['purchase', 'procRemarks'], ['pm', 'pmRemarks']] as [Team, Role][]) {
        const body = noteOf(latest, item.id, team)
        if (body && columns.has(role)) writes.set(role, { kind: 'text', value: body })
      }
      const raw = effective(item), derived = sheetPercentages(item)
      for (const cell of PCT_CELLS) {
        if (!columns.has(cell)) continue
        const value = derived[cell], source = raw[cell]
        if (value === source || (typeof value === 'number' && typeof source === 'number' && Math.abs(value - source) < 1e-9)) continue
        const v = valueOf(value, cell)
        if (v) writes.set(cell, v)
      }
      const edited = Object.keys(item.edits).length > 0
      if (edited && columns.has('procStatus')) writes.set('procStatus', { kind: 'text', value: PROC_STATUS[procurementOf(item)] })
      if (columns.has('ssStatus') && ('ssActual' in item.edits || 'ssApproved' in item.edits)) {
        const sample = (key: 'ssActual' | 'ssApproved') => String(item.edits[key] ?? item.data.cols[key] ?? '')
        if (ISO.test(sample('ssApproved'))) writes.set('ssStatus', { kind: 'text', value: 'Approved' })
        else if (ISO.test(sample('ssActual'))) writes.set('ssStatus', { kind: 'text', value: 'Under Review' })
        else if (!sample('ssActual').trim() && !sample('ssApproved').trim()) writes.set('ssStatus', { kind: 'text', value: 'Not Yet Submit' })
      }
    }
    if (!writes.size && !isInserted) continue
    let row = rowFor.get(item.id) ?? null
    if (row === null) {
      const cols = item.data.cols, key = identity(String(cols.code ?? ''), String(cols.description ?? ''))
      const candidates = rowsByKey.get(key) ?? []
      row = candidates.includes(item.pos) ? item.pos : candidates.length === 1 ? candidates[0]! : null
    }
    if (row === null) {
      if (isApp) continue
      const cols = item.data.cols
      const name = `${label} · ${[cols.code, cols.description].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || `row ${item.pos}`}`
      result.notFound.push(name)
      continue
    }
    let touched = false
    for (const [role, v] of writes) {
      const column = columns.get(role)
      if (!column) continue
      const ref = `${column}${row}`
      if (sameValue(cells.get(ref), v)) continue
      plan.writes.set(ref, v)
      touched = true
    }
    if (touched && !isInserted) result.materials++
    if ((touched || isInserted) && columns.has('lastUpdated') && ISO.test(item.updatedAt.slice(0, 10))) {
      const ref = `${columns.get('lastUpdated')}${row}`
      const v: Value = { kind: 'number', value: excelSerial(item.updatedAt.slice(0, 10)), date: true }
      if (!sameValue(cells.get(ref), v)) plan.writes.set(ref, v)
    }
  }
  if (!plan.writes.size) return { xml, changed: structural }
  result.cells += plan.writes.size

  // Shared-formula groups whose first cell is about to be overwritten get their formulas spelled out first.
  let out = xml
  for (const ref of plan.writes.keys()) {
    const cell = cells.get(ref)
    if (!cell || !/<f\b/.test(cell.inner)) continue
    plan.formulasRemoved = true
    const f = /<f\b([^>]*)/.exec(cell.inner)![1]!
    if (/\bt="shared"/.test(f) && /\bref="/.test(f)) out = unshare(out, attr(` ${f}`, 'si')!, cell)
  }
  const roleByCol = rolesByColumn(columns)
  const styleFor = (column: string, row: number, fallback?: string) => {
    const style = (col: string, r: number) => { const a = materialRows.has(r) ? cells.get(`${col}${r}`)?.attrs : undefined; return a ? attr(a, 's') : undefined }
    for (let d = 1; row - d >= FIRST_ROW || row + d <= lastRow; d++) {
      const found = style(column, row - d) ?? style(column, row + d)
      if (found) return ` s="${found}"`
    }
    if (fallback) {
      const direct = cells.get(`${fallback}${row}`)?.attrs
      const directStyle = direct ? attr(direct, 's') : undefined
      if (directStyle !== undefined) return ` s="${directStyle}"`
      for (let d = 1; row - d >= FIRST_ROW || row + d <= lastRow; d++) {
        const found = style(fallback, row - d) ?? style(fallback, row + d)
        if (found) return ` s="${found}"`
      }
    }
    return ''
  }
  const dateFormat = new Map<string, number>()
  const formatFor = (column: string) => {
    if (!dateFormat.has(column)) {
      let found = 15
      for (const c of cells.values()) {
        if (c.column !== column || c.row < FIRST_ROW || attr(c.attrs, 't') || !c.text || /<f\b/.test(c.inner)) continue
        const f = styles.formatOf(Number(attr(c.attrs, 's') ?? 0))
        if (styles.isDate(f)) { found = f; break }
      }
      dateFormat.set(column, found)
    }
    return dateFormat.get(column)!
  }
  const styled = (ref: string, attrs: string, v: Value) => {
    if (v.kind !== 'number' || !v.date) return attrs
    const current = Number(attr(attrs, 's') ?? 0), style = styles.dated(current, formatFor(/^[A-Z]+/.exec(ref)![0]))
    if (style === current) return attrs
    return / s="/.test(attrs) ? attrs.replace(/ s="[^"]*"/, ` s="${style}"`) : `${attrs} s="${style}"`
  }
  const byRow = new Map<number, [string, Value][]>()
  for (const [ref, v] of plan.writes) { const r = Number(/\d+$/.exec(ref)![0]); const list = byRow.get(r) ?? []; list.push([ref, v]); byRow.set(r, list) }
  out = out.replace(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, (whole, rowAttrs: string, inner: string | undefined) => {
    const r = Number(attr(rowAttrs, 'r'))
    const list = byRow.get(r)
    if (!list) return whole
    const pending = new Map(list)
    let body = (inner ?? '').replace(CELL, (cellXml, attrs: string) => {
      const ref = attr(attrs, 'r')!
      const v = pending.get(ref)
      if (!v) return cellXml
      pending.delete(ref)
      return writeCell(ref, styled(ref, attrs, v), v)
    })
    for (const [ref, v] of pending) {
      const column = /^[A-Z]+/.exec(ref)![0], n = columnNumber(column)
      const fallback = roleByCol.get(column) === 'pmRemarks' ? columns.get('procRemarks') : undefined
      const fresh = writeCell(ref, styled(ref, styleFor(column, r, fallback), v), v)
      let placed = false
      body = body.replace(CELL, (cellXml, attrs: string) => {
        if (placed) return cellXml
        const other = /^[A-Z]+/.exec(attr(attrs, 'r')!)![0]
        if (columnNumber(other) > n) { placed = true; return fresh + cellXml }
        return cellXml
      })
      if (!placed) body += fresh
    }
    return `<row${rowAttrs.replace(/\sspans="[^"]*"/, '')}>${body}</row>`
  })
  if (plan.formulasRemoved) result.formulasRemoved = true
  return { xml: out, changed: true }
}

/** File name for the updated workbook: the date at the end of the name ("…_21_11_26") becomes today's. */
export function updatedName(name: string, today: string) {
  const stamp = `${today.slice(8, 10)}_${today.slice(5, 7)}_${today.slice(2, 4)}`
  const base = name.replace(/\.xlsx$/i, '')
  return /_\d{1,2}_\d{1,2}_\d{2}$/.test(base) ? `${base.replace(/_\d{1,2}_\d{1,2}_\d{2}$/, `_${stamp}`)}.xlsx` : `${base}_${stamp}.xlsx`
}

export function exportToWorkbook(file: Uint8Array, pkg: Pkg, items: MatItem[], remarks: Record<string, string>, _week: string, _lastWeek: string): ExportResult & { formulasRemoved?: boolean } {
  let files: Record<string, Uint8Array>
  try { files = unzipSync(file) } catch { throw new Error('This file is not an Excel workbook (.xlsx).') }
  const book = files['xl/workbook.xml'], rels = files['xl/_rels/workbook.xml.rels']
  if (!book || !rels) throw new Error('This file is not an Excel workbook (.xlsx).')
  const targets = new Map([...strFromU8(rels).matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id')!, attr(m[0], 'Target')!]))
  const parts = new Map<string, string>()
  for (const m of strFromU8(book).matchAll(/<sheet\b[^>]*>/g)) {
    const target = targets.get(attr(m[0], 'r:id') ?? '')
    if (target) parts.set(decode(attr(m[0], 'name')!), target.startsWith('/') ? target.slice(1) : `xl/${target}`)
  }
  const strings = sharedStrings(files)
  const styles = new Styles(files['xl/styles.xml'] ? strFromU8(files['xl/styles.xml']) : '')
  // The package is printed in the sheet's title block ("PACKAGE : BP04"); a workbook of the other package is refused.
  const layout = workbookLayout(pkg)
  const first = layout.sheets.map((s) => parts.get(s.title)).find((part) => part && files[part])
  if (!first) throw new Error(`This workbook has no ${layout.sheets.map((s) => `"${s.title}"`).join(' or ')} sheet.`)
  const head = [...readCells(strFromU8(files[first]!), strings).values()].filter((c) => c.row <= 5).map((c) => c.text).join(' ')
  const named = /BP\s*-?\s*0?(\d)/i.exec(head)
  if (layout === MASTER_LAYOUT) {
    if (!/chamkarmon/i.test(head)) throw new Error('This is not the Chamkarmon Material and Joinery Tracker.')
  } else if (named && `bp0${named[1]}` !== pkg) throw new Error(`This is the BP0${named[1]} workbook. Open BP0${named[1]} in the material list to update it.`)

  const result: ExportResult & { formulasRemoved?: boolean } = { bytes: new Uint8Array(), cells: 0, materials: 0, notFound: [], photos: 0, added: 0 }
  const latest = latestRemarks(remarks)
  const context: Book = { files, parts, sheetPart: '', sheetTitle: '' }
  for (const { key, title } of layout.sheets) {
    const part = parts.get(title)
    if (!part || !files[part]) continue
    const own = items.filter((i) => i.package === pkg && i.sheet === key)
    context.sheetPart = part
    context.sheetTitle = title
    const { xml, changed } = planSheet(context, strFromU8(files[part]!), strings, own, latest, `${pkg === 'chamkarmon' ? 'Chamkarmon' : pkg.toUpperCase()} ${title}`, result, styles, layout)
    if (changed) files[part] = strToU8(xml)
  }
  if (!result.cells && !result.added) return result
  if (styles.changed) files['xl/styles.xml'] = strToU8(styles.toXml())
  if (result.formulasRemoved && files['xl/calcChain.xml']) {
    // The calculation chain lists formula cells; Excel rebuilds it, and a stale one makes it offer to repair the file.
    delete files['xl/calcChain.xml']
    files['[Content_Types].xml'] = strToU8(strFromU8(files['[Content_Types].xml']!).replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''))
    files['xl/_rels/workbook.xml.rels'] = strToU8(strFromU8(files['xl/_rels/workbook.xml.rels']!).replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''))
  }
  // Values changed under the workbook's formulas: ask Excel to recalculate when the file opens.
  const workbook = strFromU8(files['xl/workbook.xml']!)
  files['xl/workbook.xml'] = strToU8(/<calcPr\b[^>]*>/.test(workbook)
    ? workbook.replace(/<calcPr\b([^>]*?)(\/?)>/, (_, a: string, end: string) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${end}>`)
    : workbook)
  // Photos are already compressed; storing them as they are keeps the export quick on a 90 MB workbook.
  const zippable: Zippable = {}
  for (const [name, data] of Object.entries(files)) zippable[name] = [data, { level: /\.(png|jpe?g|gif|webp)$/i.test(name) ? 0 : 6 }]
  result.bytes = zipSync(zippable)
  return result
}
