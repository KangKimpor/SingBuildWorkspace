import { addDays, appliedEntries, weekStart } from './submissions'
import type { NbcActivity, NbcSubmission, NbcWeekSummary } from './types'

export interface NbcWeek {
  weekStart: string
  reportNo: string
  actual: number
  previous: number
  confirmedCount: number
  summary?: NbcWeekSummary
}

export function isValidWeekStart(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  try {
    return weekStart(value) === value
  } catch {
    return false
  }
}

/**
 * Contiguous reporting weeks from the earliest week found in summaries/submissions up to `current`
 * (the open reporting week). Labelled WK-01..WK-NN.
 * Ring %: summary overall for past weeks (carrying the previous week forward when a summary is missing),
 * and the live calculation for `current`.
 */
export function buildNbcWeeks(
  summaries: readonly NbcWeekSummary[],
  submissions: readonly NbcSubmission[],
  current: string,
  liveOverall?: number | null,
): NbcWeek[] {
  const safeCurrent = isValidWeekStart(current) ? current : weekStart()
  let earliest = safeCurrent
  for (const s of summaries) {
    if (isValidWeekStart(s.weekStart) && s.weekStart < earliest) earliest = s.weekStart
  }
  for (const s of submissions) {
    if (isValidWeekStart(s.weekStart) && s.weekStart < earliest) earliest = s.weekStart
  }

  const summaryByWeek = new Map<string, NbcWeekSummary>()
  for (const s of summaries) {
    if (isValidWeekStart(s.weekStart)) summaryByWeek.set(s.weekStart, s)
  }

  const confirmedByWeek = new Map<string, number>()
  for (const s of submissions) {
    if (s.status === 'confirmed' && isValidWeekStart(s.weekStart)) {
      confirmedByWeek.set(s.weekStart, (confirmedByWeek.get(s.weekStart) ?? 0) + 1)
    }
  }

  const weeks: NbcWeek[] = []
  let carry = 0
  let w = earliest
  let index = 0
  // Guard against malformed far-future/far-past dates while still covering multi-year projects.
  while (w <= safeCurrent && index < 520) {
    const summary = summaryByWeek.get(w)
    const isCurrent = w === safeCurrent
    const previous = summary ? summary.previous : carry
    const actual = isCurrent
      ? (liveOverall ?? summary?.overall ?? carry)
      : (summary ? summary.overall : carry)
    if (!isCurrent && summary) carry = summary.overall
    weeks.push({
      weekStart: w,
      reportNo: `WK-${String(index + 1).padStart(2, '0')}`,
      actual,
      previous,
      confirmedCount: confirmedByWeek.get(w) ?? 0,
      summary,
    })
    w = addDays(w, 7)
    index++
  }

  if (weeks.length === 0) {
    weeks.push({
      weekStart: safeCurrent,
      reportNo: 'WK-01',
      actual: liveOverall ?? 0,
      previous: liveOverall ?? 0,
      confirmedCount: confirmedByWeek.get(safeCurrent) ?? 0,
      summary: summaryByWeek.get(safeCurrent),
    })
  }
  return weeks
}

/** Resolve `?week=` to a known week, falling back to the open week on missing or invalid values. */
export function resolveSelectedWeek(
  weekParam: string | null | undefined,
  weeks: readonly NbcWeek[],
  current: string,
): NbcWeek {
  if (isValidWeekStart(weekParam)) {
    const found = weeks.find((w) => w.weekStart === weekParam)
    if (found) return found
  }
  return weeks.find((w) => w.weekStart === current) ?? weeks.at(-1)!
}

export interface AsOfWeekState {
  /** Activities with progress values as of the END of the selected week (same array ref when unchanged). */
  activitiesAsOf: NbcActivity[]
  /** Map of activityId -> progress at the END of the selected week. */
  endValues: Map<string, number>
  /** True when at least one activity differs from live values after reversing later weeks. */
  endDiffers: boolean
  /** Map of activityId -> progress at the START of the selected week (for "changed this week"). */
  startValues: Map<string, number>
  /** True when at least one activity moved during the selected week. */
  beforeDiffers: boolean
}

const byReverseAppliedOrder = (a: NbcSubmission, b: NbcSubmission) =>
  b.weekStart.localeCompare(a.weekStart)
  || (b.confirmedAt ?? '').localeCompare(a.confirmedAt ?? '')
  || b.id.localeCompare(a.id)

/**
 * Reconstruct activity values as of the END of `selectedWeek` by reversing applied entries
 * of all later weeks (newest first), and then reverse `selectedWeek` itself to obtain the
 * start-of-week baseline for "changed this week".
 *
 * Older confirmed submissions may be compacted to changed entries only: entries omitted by
 * compaction represent unchanged activities, so leaving their value untouched is exact.
 */
export function reconstructAsOfWeek(
  activities: NbcActivity[],
  submissions: readonly NbcSubmission[],
  selectedWeek: string,
  /** Skip cloning `activities` when callers only need `endValues` / `startValues` maps. */
  includeActivitiesAsOf = true,
): AsOfWeekState {
  const endValues = new Map<string, number>()
  for (let i = 0; i < activities.length; i++) {
    const a = activities[i]!
    endValues.set(a.id, a.progress)
  }
  const laterSubs: NbcSubmission[] = []
  const sameWeekSubs: NbcSubmission[] = []
  for (let i = 0; i < submissions.length; i++) {
    const s = submissions[i]!
    if (s.weekStart > selectedWeek) laterSubs.push(s)
    else if (s.weekStart === selectedWeek) sameWeekSubs.push(s)
  }
  laterSubs.sort(byReverseAppliedOrder)
  sameWeekSubs.sort(byReverseAppliedOrder)

  let endDiffers = false
  for (let sIdx = 0; sIdx < laterSubs.length; sIdx++) {
    const entries = appliedEntries(laterSubs[sIdx]!)
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!
      const cur = endValues.get(e.activityId)
      if (cur === undefined) continue
      if (cur !== e.previous) endDiffers = true
      endValues.set(e.activityId, e.previous)
    }
  }

  let startValues = endValues
  let beforeDiffers = false
  if (sameWeekSubs.length > 0) {
    startValues = new Map(endValues)
    for (let sIdx = 0; sIdx < sameWeekSubs.length; sIdx++) {
      const entries = appliedEntries(sameWeekSubs[sIdx]!)
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i]!
        const cur = startValues.get(e.activityId)
        if (cur === undefined) continue
        if (cur !== e.previous) beforeDiffers = true
        startValues.set(e.activityId, e.previous)
      }
    }
  }

  const activitiesAsOf = includeActivitiesAsOf && endDiffers
    ? activities.map((a) => {
        const value = endValues.get(a.id)
        return value !== undefined && value !== a.progress ? { ...a, progress: value } : a
      })
    : activities

  return { activitiesAsOf, endValues, endDiffers, startValues, beforeDiffers }
}
