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
import type { SiteTracker, SiteWeek } from './types'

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

type CellPatch =
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'empty' }

/**
 * Replaces or inserts specific cells inside a worksheet XML string while preserving each cell's `s` style attribute,
 * and clears cached `<v>` values from formula cells so Excel recalculates them fresh on open.
 */
function patchSheetXml(xml: string, patches: Map<string, CellPatch>): { xml: string; written: number } {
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
      const cleanedInner = inner.replace(/<v>[\s\S]*?<\/v>/g, '')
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

  // 3. MANPOWER
  const mpPatches = new Map<string, CellPatch>()
  week.manpower.slice(0, 11).forEach((row, idx) => {
    const r = row.excelRow ?? 7 + idx
    mpPatches.set(`B${r}`, { kind: 'text', value: row.trade })
    mpPatches.set(`C${r}`, { kind: 'text', value: row.type })
    for (let d = 0; d < 7; d++) {
      mpPatches.set(`${colLetter(4 + d)}${r}`, { kind: 'number', value: row.days[d] ?? 0 })
    }
    mpPatches.set(`L${r}`, row.remark ? { kind: 'text', value: row.remark } : { kind: 'empty' })
  })
  applySheet('MANPOWER', mpPatches)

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

  // 5. Force full calculation on open in workbook.xml & clear cached values in OVERALL SITE PROGRESS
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
    files['xl/workbook.xml'] = strToU8(wbXml)
  }

  // Drop calcChain.xml so Excel rebuilds dependency graph cleanly
  delete files['xl/calcChain.xml']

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

  // 2. All 9 Floor & Common Work sheets
  for (const fl of calc.floors) {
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
      { t: 's', v: 'Type', s: S_HEAD },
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
      { t: 's', v: row.type },
      ...row.days.map((d) => ({ t: 'n' as const, v: d })),
      { t: 'f', f: `SUM(C${r}:I${r})`, s: S_BOLD },
      row.remark ? { t: 's', v: row.remark } : null,
    ])
  }
  const lastMpRow = mpRows.length
  mpRows.push([
    { t: 's', v: 'TOTAL', s: S_BOLD },
    null,
    ...[0, 1, 2, 3, 4, 5, 6].map((i) => ({
      t: 'f' as const,
      f: `SUM(${colLetter(3 + i)}${firstMpRow}:${colLetter(3 + i)}${lastMpRow})`,
      s: S_BOLD,
    })),
    { t: 'f', f: `SUM(J${firstMpRow}:J${lastMpRow})`, s: S_BOLD },
    null,
  ])
  sheets.push({ name: 'MANPOWER', yellow: true, cols: [22, 12, 11, 11, 11, 11, 11, 11, 11, 10, 22], rows: mpRows })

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
