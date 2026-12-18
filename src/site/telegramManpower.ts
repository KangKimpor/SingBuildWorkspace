import type { ManpowerRow, ManpowerType } from './types'

export type ManpowerCategoryKey =
  | 'foreman'
  | 'safety'
  | 'tiler'
  | 'steel'
  | 'carpenter'
  | 'mep'
  | 'painter'
  | 'cleaner'
  | 'subcon'

export interface TelegramMessage {
  id: number
  date: string
  sender: string
  text: string
}

export interface DailyManpowerReport {
  /** YYYY-MM-DD (Phnom Penh local date). */
  date: string
  counts: Partial<Record<ManpowerCategoryKey, number>>
  total: number | null
  totalMatches: boolean | null
  warnings: string[]
  messageId?: number
  sourceDate?: string
}

/**
 * Fixed order and tolerant Khmer label stems for the foreman's daily Telegram report.
 * Edit this one table to teach new spellings; position fallback covers the rest.
 */
const CATEGORY_DEFS: readonly { key: ManpowerCategoryKey; stems: readonly string[] }[] = [
  { key: 'foreman', stems: ['មេការ', 'មេកា'] },
  { key: 'safety', stems: ['សុវត្ថិ', 'សុវត្តិ', 'សុវត្ថ', 'សុវត្ត'] },
  { key: 'tiler', stems: ['ការ៉ូ', 'ការូ', 'ឥដ្ឋ', 'ឥដ'] },
  { key: 'steel', stems: ['ដែក', 'ដែ'] },
  { key: 'carpenter', stems: ['ឈើ'] },
  { key: 'mep', stems: ['ទឹក', 'ភ្លើង', 'ភ្លើ'] },
  { key: 'painter', stems: ['ថ្នាំ', 'ថ្ន'] },
  { key: 'cleaner', stems: ['អនាម', 'អនា'] },
  { key: 'subcon', stems: ['ម៉ៅ', 'ក្រៅ'] },
]

const TOTAL_STEMS: readonly string[] = ['សរុប']

const KHMER_DIGITS = '០១២៣៤៥៦៧៨៩'
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u2060\u00AD]/g
const LINE_SPLIT_RE = /\r?\n|\r|\u2028|\u2029/

function normalizeDigits(text: string): string {
  return text.replace(/[០-៩]/g, (ch) => String(KHMER_DIGITS.indexOf(ch)))
}

function cleanText(text: string): string {
  return normalizeDigits(text)
    .replace(ZERO_WIDTH_RE, '')
    .replace(/：/g, ':')
    .normalize('NFC')
}

function normalizeLabel(label: string): string {
  return label.normalize('NFC').replace(ZERO_WIDTH_RE, '').replace(/\s+/g, '').toLowerCase()
}

const NORMALIZED_CATEGORY_DEFS = CATEGORY_DEFS.map((def) => ({
  key: def.key,
  stems: def.stems.map(normalizeLabel),
}))
const NORMALIZED_TOTAL_STEMS = TOTAL_STEMS.map(normalizeLabel)

// <label> : <number> [នាក់], tolerating spaces on either side of the colon and Khmer digits (pre-normalised).
const VALUE_LINE_RE = /^([^\d:]+?)\s*:\s*(\d+)\s*(?:នាក់)?\s*$/

const YMD_RE = /(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/g
const DMY_RE = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/g

function padded(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

function toIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const dt = new Date(Date.UTC(year, month - 1, day))
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null
  return `${padded(year, 4)}-${padded(month, 2)}-${padded(day, 2)}`
}

function boundedMatch(line: string, match: RegExpExecArray): boolean {
  const start = match.index
  const end = start + match[0].length
  if (start > 0 && /\d/.test(line[start - 1]!)) return false
  if (end < line.length && /\d/.test(line[end]!)) return false
  return true
}

function findDateInText(text: string): { iso: string; raw: string } | null {
  for (const rawLine of text.split(LINE_SPLIT_RE)) {
    const line = rawLine.trim()
    if (!line) continue

    YMD_RE.lastIndex = 0
    let match = YMD_RE.exec(line)
    while (match) {
      if (boundedMatch(line, match)) {
        const iso = toIsoDate(Number(match[1]), Number(match[2]), Number(match[3]))
        if (iso) return { iso, raw: match[0] }
      }
      match = YMD_RE.exec(line)
    }

    DMY_RE.lastIndex = 0
    match = DMY_RE.exec(line)
    while (match) {
      if (boundedMatch(line, match)) {
        const day = Number(match[1])
        // DD/MM/YYYY is only accepted when unambiguous (first part > 12); Khmer reports use day-first dates.
        if (day > 12) {
          const iso = toIsoDate(Number(match[3]), Number(match[2]), day)
          if (iso) return { iso, raw: match[0] }
        }
      }
      match = DMY_RE.exec(line)
    }
  }
  return null
}

function matchCategoryLabel(label: string): ManpowerCategoryKey | null {
  const norm = normalizeLabel(label)
  for (const def of NORMALIZED_CATEGORY_DEFS) {
    if (def.stems.some((stem) => stem.length > 0 && norm.includes(stem))) return def.key
  }
  return null
}

function parseReport(text: string, fallbackDate?: string): DailyManpowerReport | null {
  const clean = cleanText(text)
  const warnings: string[] = []
  const parsedDate = findDateInText(clean)
  let date: string
  let sourceDate: string | undefined

  if (parsedDate) {
    date = parsedDate.iso
    sourceDate = parsedDate.raw
  } else if (fallbackDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate)) {
    date = fallbackDate
    warnings.push('date taken from message time')
  } else {
    return null
  }

  const categoryLines: { label: string; value: number }[] = []
  let total: number | null = null

  for (const rawLine of clean.split(LINE_SPLIT_RE)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = VALUE_LINE_RE.exec(line)
    if (!match) continue
    const label = normalizeLabel(match[1]!)
    const value = Number(match[2])
    if (!Number.isFinite(value)) continue
    if (NORMALIZED_TOTAL_STEMS.some((stem) => label.includes(stem))) {
      if (total === null) total = value
      continue
    }
    if (total === null) categoryLines.push({ label: match[1]!.trim(), value })
  }

  if (categoryLines.length < 4) return null

  const counts: Partial<Record<ManpowerCategoryKey, number>> = {}
  const positional = categoryLines.length === CATEGORY_DEFS.length
  categoryLines.forEach((line, index) => {
    let key = matchCategoryLabel(line.label)
    if (key && key in counts) key = null
    if (!key && positional) {
      const posKey = CATEGORY_DEFS[index]!.key
      if (!(posKey in counts)) key = posKey
    }
    if (key) counts[key] = line.value
  })

  const keys = Object.keys(counts) as ManpowerCategoryKey[]
  const sum = keys.reduce((acc, key) => acc + (counts[key] ?? 0), 0)
  const totalMatches = total === null ? null : total === sum
  if (keys.length < CATEGORY_DEFS.length) warnings.push(`Only ${keys.length} of ${CATEGORY_DEFS.length} categories found`)
  if (total === null) warnings.push('Total line not found')
  else if (!totalMatches) warnings.push(`Total (${total}) does not match sum (${sum})`)

  const report: DailyManpowerReport = {
    date,
    counts,
    total,
    totalMatches,
    warnings,
  }
  if (sourceDate !== undefined) report.sourceDate = sourceDate
  return report
}

export function parseManpowerMessage(text: string): DailyManpowerReport | null {
  return parseReport(text)
}

/** Parses messages and keeps the latest (highest id) report for each report date, sorted by date. */
export function parseManpowerMessages(messages: readonly TelegramMessage[]): DailyManpowerReport[] {
  const latestByDate = new Map<string, DailyManpowerReport>()
  for (const message of messages) {
    const fallback = typeof message.date === 'string' ? message.date.slice(0, 10) : undefined
    const report = parseReport(message.text, fallback)
    if (!report) continue
    report.messageId = message.id
    const existing = latestByDate.get(report.date)
    if (!existing || message.id > (existing.messageId ?? -Infinity)) latestByDate.set(report.date, report)
  }
  return [...latestByDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export const MANPOWER_IMPORT_MAP: Record<
  ManpowerCategoryKey,
  { trade: string; type: ManpowerType; aliases: string[] }
> = {
  foreman: {
    trade: 'Site Supervisor',
    type: 'Direct',
    aliases: ['Site Supervisor', 'Supervisor', 'Foreman', 'Site Foreman'],
  },
  safety: {
    trade: 'Safety Officer',
    type: 'Direct',
    aliases: ['Safety Officer', 'Safety', 'Safety Supervisor', 'HSE'],
  },
  tiler: {
    trade: 'Mason / Plasterer',
    type: 'Direct',
    aliases: ['Mason / Plasterer', 'Mason', 'Plasterer', 'Tiler', 'Bricklayer', 'Masonry'],
  },
  steel: {
    trade: 'Steel fixer',
    type: 'Direct',
    aliases: ['Steel fixer', 'Steel', 'Steelworker', 'Rebar'],
  },
  carpenter: {
    trade: 'Carpenter',
    type: 'Direct',
    aliases: ['Carpenter', 'Carpenters', 'Joinery', 'Woodwork'],
  },
  mep: {
    // One combined foreman count: do not match the separate seeded "Electrician" or "Plumber" rows.
    trade: 'Plumber / Electrician',
    type: 'MEP',
    aliases: ['Plumber / Electrician', 'Plumber & Electrician', 'Plumber and Electrician', 'Plumbing & Electrical', 'MEP'],
  },
  painter: {
    trade: 'Painter',
    type: 'Direct',
    aliases: ['Painter', 'Painters', 'Painting'],
  },
  cleaner: {
    trade: 'Cleaner',
    type: 'Direct',
    aliases: ['Cleaner', 'Cleaners', 'Sanitation', 'Cleaning'],
  },
  subcon: {
    trade: 'Sub-Con',
    type: 'Sub-con',
    aliases: ['Sub-Con', 'Sub-con', 'Subcon', 'Subcontractor', 'Sub-contractor', 'Sub contractor'],
  },
}

function normalizeTradeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, '')
}

/** Pure UTC calendar-day arithmetic on YYYY-MM-DD strings (no local-timezone drift). */
function addDaysIso(date: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

export interface AppliedTelegramDay {
  date: string
  dayIndex: number
  total: number
  totalMatches: boolean | null
}

export interface SkippedTelegramDay {
  date: string
  reason: string
}

export function applyTelegramManpower(
  rows: readonly ManpowerRow[],
  reports: readonly DailyManpowerReport[],
  weekStart: string,
): {
  rows: ManpowerRow[]
  applied: AppliedTelegramDay[]
  skipped: SkippedTelegramDay[]
  createdTrades: string[]
  naDays: number[]
} {
  const nextRows: ManpowerRow[] = rows.map((row) => ({
    ...row,
    days: [...row.days] as ManpowerRow['days'],
  }))
  const cloned = new Set<number>(nextRows.map((_, index) => index))
  const existingIds = new Set(nextRows.map((r) => r.id))
  const idBase = `mp-${Date.now().toString(36)}`
  let idSeq = 0

  function makeId(): string {
    let id: string
    do {
      id = idSeq === 0 ? idBase : `${idBase}-${idSeq}`
      idSeq++
    } while (existingIds.has(id))
    existingIds.add(id)
    return id
  }

  function ensureMutable(index: number): ManpowerRow {
    if (cloned.has(index)) return nextRows[index]!
    const current = nextRows[index]!
    const copy: ManpowerRow = { ...current, days: [...current.days] as ManpowerRow['days'] }
    nextRows[index] = copy
    cloned.add(index)
    return copy
  }

  const rowIndexByKey = new Map<ManpowerCategoryKey, number>()
  const createdTrades: string[] = []

  function findOrCreateRow(key: ManpowerCategoryKey): number {
    const cached = rowIndexByKey.get(key)
    if (cached !== undefined) return cached
    const mapping = MANPOWER_IMPORT_MAP[key]
    const names = new Set([mapping.trade, ...mapping.aliases].map(normalizeTradeName))
    const index = nextRows.findIndex((row) => names.has(normalizeTradeName(row.trade)))
    if (index >= 0) {
      rowIndexByKey.set(key, index)
      return index
    }
    const created: ManpowerRow = {
      id: makeId(),
      trade: mapping.trade,
      type: mapping.type,
      days: [0, 0, 0, 0, 0, 0, 0],
      remark: '',
    }
    nextRows.push(created)
    const createdIndex = nextRows.length - 1
    cloned.add(createdIndex)
    createdTrades.push(mapping.trade)
    rowIndexByKey.set(key, createdIndex)
    return createdIndex
  }

  const applied: AppliedTelegramDay[] = []
  const skipped: SkippedTelegramDay[] = []

  for (const report of reports) {
    let dayIndex = -1
    for (let day = 0; day < 7; day++) {
      if (addDaysIso(weekStart, day) === report.date) {
        dayIndex = day
        break
      }
    }
    if (dayIndex < 0) {
      skipped.push({ date: report.date, reason: 'outside week' })
      continue
    }

    for (const def of CATEGORY_DEFS) {
      if (!(def.key in report.counts)) continue
      const value = report.counts[def.key]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const row = ensureMutable(findOrCreateRow(def.key))
      row.days[dayIndex] = Math.max(0, Math.round(value))
    }

    const keys = Object.keys(report.counts) as ManpowerCategoryKey[]
    const sum = keys.reduce((acc, key) => acc + (report.counts[key] ?? 0), 0)
    applied.push({
      date: report.date,
      dayIndex,
      total: report.total ?? sum,
      totalMatches: report.totalMatches,
    })
  }

  // Days in this week without an imported report become N/A (null) wherever the cell is still 0 or already null.
  // Non-zero manual entries are preserved; days with a report keep their values for untouched/unmapped rows.
  const reportedDays = new Set(applied.map((entry) => entry.dayIndex))
  const naDaySet = new Set<number>()
  for (const row of nextRows) {
    for (let day = 0; day < 7; day++) {
      if (reportedDays.has(day)) continue
      const current = row.days[day]
      if (current === 0 || current === null || current === undefined) {
        row.days[day] = null
        naDaySet.add(day)
      }
    }
  }
  const naDays = [...naDaySet].sort((a, b) => a - b)

  return { rows: nextRows, applied, skipped, createdTrades, naDays }
}
