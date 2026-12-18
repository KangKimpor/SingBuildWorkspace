import { addDays } from '@/nbc/submissions'
import { daysBetween } from '@/nbc/plan'
import type {
  ManpowerDays,
  ManpowerRow,
  SiteCategory,
  SiteFloor,
  SiteInfo,
  SiteStructure,
  SiteSubgroup,
  SiteWeek,
} from './types'

/** Replicates Excel's `IFERROR(AVERAGE(range), 0)`: averages numeric entries and ignores blanks (null/undefined). */
export function excelAverage(values: readonly (number | null | undefined)[]): number {
  let sum = 0
  let count = 0
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v
      count++
    }
  }
  return count > 0 ? sum / count : 0
}

export interface ActivityCalc {
  id: string
  name: string
  excelRow: number
  prev: number | null
  curr: number | null
  delta: number
}

export interface SubgroupCalc {
  id: string
  name: string
  excelRow: number
  prev: number
  curr: number
  delta: number
  activities: ActivityCalc[]
}

export interface CategoryCalc {
  id: string
  name: string
  weight: number
  excelRow: number
  stage?: 'design' | 'handover'
  /** True when a Design Stage category has no numeric inputs yet (displayed as TBC). */
  tbc?: boolean
  prev: number
  curr: number
  delta: number
  subgroups: SubgroupCalc[]
  activities: ActivityCalc[]
  leafCount: number
  changedCount: number
}

export interface FloorCalc {
  id: string
  sheetName: string
  shortLabel: string
  activityWeight: number
  stage?: 'design' | 'handover'
  tbc?: boolean
  weightSum: number
  prev: number
  curr: number
  delta: number
  categories: CategoryCalc[]
  leafCount: number
  startedCount: number
  completedCount: number
  changedCount: number
}

export interface OverallCalc {
  floors: FloorCalc[]
  construction: number
  constructionPrev: number
  design: number | null
  handover: number
  overall: number
  overallPrev: number
  delta: number
  totalLeaves: number
  completedLeaves: number
  changedLeaves: number
}

const valOf = (map: Record<string, number> | undefined, id: string): number | null => {
  if (!map || !(id in map)) return null
  const v = map[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function calcSubgroup(sub: SiteSubgroup, currMap: Record<string, number>, prevMap?: Record<string, number>): SubgroupCalc {
  const activities: ActivityCalc[] = sub.activities.map((a) => {
    const prev = valOf(prevMap, a.id) ?? 0
    const curr = valOf(currMap, a.id) ?? 0
    return {
      id: a.id,
      name: a.name,
      excelRow: a.excelRow,
      prev,
      curr,
      delta: curr - prev,
    }
  })
  const prev = excelAverage(activities.map((a) => a.prev))
  const curr = excelAverage(activities.map((a) => a.curr))
  const delta = excelAverage(activities.map((a) => a.delta))
  return { id: sub.id, name: sub.name, excelRow: sub.excelRow, prev, curr, delta, activities }
}

function calcCategory(cat: SiteCategory, currMap: Record<string, number>, prevMap?: Record<string, number>): CategoryCalc {
  const allowBlank = cat.stage === 'design'
  if (cat.subgroups.length > 0) {
    const subgroups = cat.subgroups.map((s) => calcSubgroup(s, currMap, prevMap))
    const prev = excelAverage(subgroups.map((s) => s.prev))
    const curr = excelAverage(subgroups.map((s) => s.curr))
    const delta = excelAverage(subgroups.map((s) => s.delta))
    let leafCount = 0
    let changedCount = 0
    for (const s of subgroups) {
      for (const a of s.activities) {
        leafCount++
        if (Math.abs(a.delta) > 1e-9) changedCount++
      }
    }
    return {
      id: cat.id,
      name: cat.name,
      weight: cat.weight,
      excelRow: cat.excelRow,
      stage: cat.stage,
      prev,
      curr,
      delta,
      subgroups,
      activities: [],
      leafCount,
      changedCount,
    }
  }
  const activities: ActivityCalc[] = cat.activities.map((a) => {
    const rawPrev = valOf(prevMap, a.id)
    const rawCurr = valOf(currMap, a.id)
    const prev = allowBlank ? rawPrev : (rawPrev ?? 0)
    const curr = allowBlank ? rawCurr : (rawCurr ?? 0)
    return {
      id: a.id,
      name: a.name,
      excelRow: a.excelRow,
      prev,
      curr,
      delta: (curr ?? 0) - (prev ?? 0),
    }
  })
  const hasAnyCurr = activities.some((a) => a.curr !== null)
  const prev = excelAverage(activities.map((a) => a.prev))
  const curr = excelAverage(activities.map((a) => a.curr))
  const delta = allowBlank ? (hasAnyCurr ? curr - prev : 0) : excelAverage(activities.map((a) => a.delta))
  const changedCount = activities.filter((a) => Math.abs(a.delta) > 1e-9).length
  return {
    id: cat.id,
    name: cat.name,
    weight: cat.weight,
    excelRow: cat.excelRow,
    stage: cat.stage,
    tbc: allowBlank && !hasAnyCurr,
    prev,
    curr,
    delta,
    subgroups: [],
    activities,
    leafCount: activities.length,
    changedCount,
  }
}

export function calcFloor(
  floor: SiteFloor,
  currMap: Record<string, number>,
  prevMap?: Record<string, number>,
): FloorCalc {
  const categories = floor.categories.map((c) => calcCategory(c, currMap, prevMap))
  let curr = 0
  let prev = 0
  let weightSum = 0
  let leafCount = 0
  let startedCount = 0
  let completedCount = 0
  let changedCount = 0

  for (const c of categories) {
    if (floor.stage) {
      // Dedicated Design Stage or Handover Stage sheet: category weight sums to 1 (100% of that stage).
      curr += c.weight * c.curr
      prev += c.weight * c.prev
      weightSum += c.weight
    } else if (!c.stage) {
      // Construction floor: only construction categories roll up into the floor's D5 total.
      curr += c.weight * c.curr
      prev += c.weight * c.prev
      weightSum += c.weight
    }
    leafCount += c.leafCount
    changedCount += c.changedCount
    const leaves = c.subgroups.length > 0 ? c.subgroups.flatMap((s) => s.activities) : c.activities
    for (const a of leaves) {
      if (a.curr !== null && a.curr > 0) startedCount++
      if (a.curr !== null && a.curr >= 1 - 1e-9) completedCount++
    }
  }
  const tbc = floor.stage === 'design' && categories.every((c) => c.tbc)
  return {
    id: floor.id,
    sheetName: floor.sheetName,
    shortLabel: floor.shortLabel,
    activityWeight: floor.activityWeight,
    stage: floor.stage,
    tbc,
    weightSum,
    prev,
    curr,
    delta: curr - prev,
    categories,
    leafCount,
    startedCount,
    completedCount,
    changedCount,
  }
}

export function calcOverall(
  structure: SiteStructure,
  info: SiteInfo,
  week: SiteWeek,
  prevWeek?: SiteWeek,
): OverallCalc {
  const floors = structure.floors.map((f) => calcFloor(f, week.progress, prevWeek?.progress))
  const constructionFloors = floors.filter((f) => !f.stage)
  const totalWeight = constructionFloors.reduce((sum, f) => sum + f.activityWeight, 0)
  const construction = totalWeight > 0
    ? constructionFloors.reduce((sum, f) => sum + f.curr * f.activityWeight, 0) / totalWeight
    : 0
  const constructionPrev = totalWeight > 0
    ? constructionFloors.reduce((sum, f) => sum + f.prev * f.activityWeight, 0) / totalWeight
    : 0

  // Prefer dedicated stage sheets (Design Stage / Handover Stage); fall back to stage categories if any.
  const designFloor = floors.find((f) => f.stage === 'design')
  const handoverFloor = floors.find((f) => f.stage === 'handover')
  let designCat: CategoryCalc | undefined
  let handoverCat: CategoryCalc | undefined
  if (!designFloor || !handoverFloor) {
    for (const fl of floors) {
      for (const cat of fl.categories) {
        if (!designFloor && cat.stage === 'design') designCat = cat
        if (!handoverFloor && cat.stage === 'handover') handoverCat = cat
      }
    }
  }

  const weights = info.stageWeights ?? { design: 0.05, construction: 0.9, handover: 0.05 }
  const design = designFloor
    ? (designFloor.tbc ? null : designFloor.curr)
    : designCat
      ? (designCat.tbc ? null : designCat.curr)
      : week.designPct
  const handover = handoverFloor
    ? handoverFloor.curr
    : handoverCat
      ? handoverCat.curr
      : (week.handoverPct ?? 0)
  const overall = weights.design * (design ?? 0) + weights.construction * construction + weights.handover * handover
  const designPrev = designFloor ? designFloor.prev : designCat ? designCat.prev : (prevWeek?.designPct ?? 0)
  const handoverPrev = handoverFloor ? handoverFloor.prev : handoverCat ? handoverCat.prev : (prevWeek?.handoverPct ?? 0)
  const overallPrev = prevWeek?.actualPct !== null && prevWeek?.actualPct !== undefined
    ? prevWeek.actualPct
    : weights.design * designPrev + weights.construction * constructionPrev + weights.handover * handoverPrev

  let totalLeaves = 0
  let completedLeaves = 0
  let changedLeaves = 0
  for (const f of floors) {
    totalLeaves += f.leafCount
    completedLeaves += f.completedCount
    changedLeaves += f.changedCount
  }

  return {
    floors,
    construction,
    constructionPrev,
    design,
    handover,
    overall,
    overallPrev,
    delta: overall - overallPrev,
    totalLeaves,
    completedLeaves,
    changedLeaves,
  }
}

export interface ContractualDatesCalc {
  commenceDate: string
  completionDate: string
  projectDuration: number | null
  elapsedDuration: number | null
  remainingDuration: number | null
  elapsedPct: number | null
}

/** Matches EXECUTIVE SUMMARY Table 2 formulas using the reporting week end date. */
export function calcContractualDates(info: SiteInfo, weekStart: string): ContractualDatesCalc {
  const weekEnd = addDays(weekStart, 6)
  const hasStart = /^\d{4}-\d{2}-\d{2}$/.test(info.commenceDate)
  const hasEnd = /^\d{4}-\d{2}-\d{2}$/.test(info.completionDate)
  const projectDuration = hasStart && hasEnd ? Math.max(0, daysBetween(info.commenceDate, info.completionDate)) : null
  const elapsedDuration = hasStart ? Math.max(0, daysBetween(info.commenceDate, weekEnd)) : null
  const remainingDuration = projectDuration !== null && elapsedDuration !== null
    ? Math.max(0, projectDuration - elapsedDuration)
    : null
  const elapsedPct = projectDuration !== null && elapsedDuration !== null
    ? (projectDuration === 0 ? 0 : elapsedDuration / projectDuration)
    : null
  return {
    commenceDate: info.commenceDate,
    completionDate: info.completionDate,
    projectDuration,
    elapsedDuration,
    remainingDuration,
    elapsedPct,
  }
}

export interface ManpowerStats {
  dates: string[]
  dayLabels: string[]
  rowTotals: number[]
  dailyTotals: [number, number, number, number, number, number, number]
  totalManDays: number
  averageDaily: number
  peak: { count: number; dayIndex: number; label: string }
  lowest: { count: number; dayIndex: number; label: string }
  largestTrade: { name: string; count: number } | null
  byType: { type: string; total: number }[]
}

const shortDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' })

/**
 * Tolerantly normalises persisted manpower days into a 7-slot tuple.
 * Explicit `null` means N/A and is preserved; finite numbers are kept unchanged
 * (old all-number data loads identically); anything else falls back to 0.
 */
export function normalizeManpowerDays(raw: unknown): ManpowerDays {
  const source: readonly unknown[] = Array.isArray(raw) ? raw : []
  return Array.from({ length: 7 }, (_, i) => {
    const value = source[i]
    if (value === null) return null
    if (typeof value === 'number' && Number.isFinite(value)) return value
    return 0
  }) as ManpowerDays
}

export function formatShortDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  if (!Number.isFinite(+d)) return iso
  return shortDayFmt.format(d).replace(',', '')
}

export function calcManpower(rows: readonly ManpowerRow[], weekStart: string): ManpowerStats {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  const dayLabels = dates.map(formatShortDay)
  const dailyTotals: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0]
  const rowTotals: number[] = []
  const byTypeMap = new Map<string, number>()

  let bestTrade: { name: string; count: number } | null = null

  for (const row of rows) {
    let rowSum = 0
    for (let i = 0; i < 7; i++) {
      // null = N/A (no report yet) counts as 0; only finite numeric values contribute.
      const raw = row.days[i]
      const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0
      dailyTotals[i] = dailyTotals[i]! + n
      rowSum += n
    }
    rowTotals.push(rowSum)
    byTypeMap.set(row.type || 'Direct', (byTypeMap.get(row.type || 'Direct') ?? 0) + rowSum)
    if (bestTrade === null || rowSum > bestTrade.count) {
      bestTrade = { name: row.trade, count: rowSum }
    }
  }

  const totalManDays = dailyTotals.reduce((a, b) => a + b, 0)
  const averageDaily = totalManDays / 7

  let peakIdx = 0
  let lowIdx = 0
  for (let i = 1; i < 7; i++) {
    if (dailyTotals[i]! > dailyTotals[peakIdx]!) peakIdx = i
    if (dailyTotals[i]! < dailyTotals[lowIdx]!) lowIdx = i
  }

  return {
    dates,
    dayLabels,
    rowTotals,
    dailyTotals,
    totalManDays,
    averageDaily,
    peak: { count: dailyTotals[peakIdx]!, dayIndex: peakIdx, label: dayLabels[peakIdx]! },
    lowest: { count: dailyTotals[lowIdx]!, dayIndex: lowIdx, label: dayLabels[lowIdx]! },
    largestTrade: bestTrade && bestTrade.count > 0 ? bestTrade : null,
    byType: [...byTypeMap.entries()].map(([type, total]) => ({ type, total })),
  }
}

/** Replicates EXECUTIVE SUMMARY Column J (Slide 2 Link Preview). */
export function buildSlidePreview(keyWorks: readonly string[], nextWeekPlan: readonly string[]): string[] {
  const works = keyWorks.map((s) => s.trim()).filter(Boolean)
  const next = nextWeekPlan.map((s) => s.trim()).filter(Boolean)
  const lines: string[] = ['This week, focus on:']
  for (const w of works) lines.push(`•  ${w}`)
  if (next.length > 0) {
    lines.push('Next week plan:')
    for (const n of next) lines.push(`•  ${n}`)
  }
  return lines
}

export function sortWeeks(weeks: readonly SiteWeek[]): SiteWeek[] {
  return [...weeks].sort((a, b) => a.weekStart.localeCompare(b.weekStart))
}

export function previousWeekOf(weeks: readonly SiteWeek[], weekStart: string): SiteWeek | undefined {
  const sorted = sortWeeks(weeks)
  let prev: SiteWeek | undefined
  for (const w of sorted) {
    if (w.weekStart < weekStart) prev = w
    else break
  }
  return prev
}

/** Builds a new reporting week carried forward from the latest preceding week. */
export function createNextWeekDraft(
  projectId: string,
  weeks: readonly SiteWeek[],
  targetWeekStart: string,
  carryOverNextPlan = false,
): SiteWeek {
  const sorted = sortWeeks(weeks)
  const prev = previousWeekOf(sorted, targetWeekStart) ?? sorted.at(-1)
  const nextNo = (sorted.reduce((max, w) => Math.max(max, w.weekNo), 0) || 0) + 1
  const manpower: ManpowerRow[] = (prev?.manpower ?? []).map((m) => ({
    ...m,
    days: [null, null, null, null, null, null, null],
    remark: '',
  }))
  return {
    projectId,
    weekStart: targetWeekStart,
    weekNo: nextNo,
    reportNo: `WK-${String(nextNo).padStart(2, '0')}`,
    progress: { ...prev?.progress },
    manpower,
    keyWorks: carryOverNextPlan ? [...(prev?.nextWeekPlan ?? [])] : [],
    nextWeekPlan: [],
    plannedPct: null,
    actualPct: prev?.actualPct ?? 0,
    designPct: prev?.designPct ?? null,
    handoverPct: prev?.handoverPct ?? 0,
    updatedAt: new Date().toISOString(),
    updatedBy: null,
  }
}

/** Parses user-typed percentage text ("45", "45%", "45.5") into [0, 1], or `null` when cleared. */
export function parseSitePercent(text: string): { value: number | null; error?: string } {
  const clean = text.trim().replace(/%$/, '').trim()
  if (clean === '') return { value: null }
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(clean)) return { value: null, error: 'Enter a percentage between 0 and 100.' }
  const num = Number(clean)
  if (!Number.isFinite(num)) return { value: null, error: 'Enter a valid number.' }
  const clamped = Math.max(0, Math.min(100, num))
  return {
    value: Math.round((clamped / 100) * 1e6) / 1e6,
    error: num !== clamped ? 'Clamped to 0%–100%.' : undefined,
  }
}

export function formatPctInput(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  const pct = Math.round(value * 10000) / 100
  return Number.isInteger(pct) ? String(pct) : String(pct)
}
