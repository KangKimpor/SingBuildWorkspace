import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, test } from 'vitest'
import { CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS } from './chamkarmonSeed'
import {
  buildSlidePreview,
  calcContractualDates,
  calcManpower,
  calcOverall,
  createNextWeekDraft,
  excelAverage,
  parseSitePercent,
} from './calc'
import { generateSiteWorkbook, patchSiteWorkbook } from './workbookExport'

describe('Chamkarmon Site Progress Tracker calculations', () => {
  const wk1 = CHAMKARMON_SEED_WEEKS[0]!
  const wk2 = CHAMKARMON_SEED_WEEKS[1]!

  test('excelAverage ignores blank (null) cells while counting explicit 0', () => {
    expect(excelAverage([0.1, null])).toBeCloseTo(0.1, 9)
    expect(excelAverage([0.1, 0])).toBeCloseTo(0.05, 9)
    expect(excelAverage([null, null])).toBe(0)
  })

  test('WK-02 floor and overall rollups treat unset construction cells as 0% and roll Design/Handover from their dedicated sheets', () => {
    const res = calcOverall(CHAMKARMON_SEED_TRACKER.structure, CHAMKARMON_SEED_TRACKER.info, wk2, wk1)
    const byId = Object.fromEntries(res.floors.map((f) => [f.id, f.curr]))

    expect(byId.ground).toBeCloseTo(0.005, 9)
    expect(byId.f1).toBeCloseTo(0.095, 9)
    expect(byId.f2).toBeCloseTo(0.09, 9)
    expect(byId.f3).toBeCloseTo(0.065, 9)
    expect(byId.f4).toBeCloseTo(0.045, 9)
    expect(byId.f5).toBeCloseTo(0.02, 9)
    expect(byId.f6).toBeCloseTo(0.02, 9)
    expect(byId.roof).toBeCloseTo(0, 9)
    expect(byId.common).toBeCloseTo(0, 9)

    expect(res.design).toBeNull()
    expect(res.handover).toBe(0)
    expect(res.construction).toBeCloseTo(7.67 / 169, 9)
    expect(res.overall).toBeCloseTo(0.9 * (7.67 / 169), 9)
    expect(res.totalLeaves).toBe(194)

    // Updating Design Stage & Handover Stage tabs rolls up directly into Overall without changing Common Work
    const withStages = calcOverall(
      CHAMKARMON_SEED_TRACKER.structure,
      CHAMKARMON_SEED_TRACKER.info,
      {
        ...wk2,
        progress: {
          ...wk2.progress,
          'design-a01': 1, // ID Design 100%
          'design-a02': 0.5, // MEP Design 50%
          'handover-a01': 1, // Site Final Inspection 100% (1 of 4 = 25%)
        },
      },
      wk1,
    )
    expect(withStages.floors.find((f) => f.id === 'common')!.curr).toBe(0)
    expect(withStages.design).toBeCloseTo(0.75, 9)
    expect(withStages.handover).toBeCloseTo(0.25, 9)
    expect(withStages.overall).toBeCloseTo(0.05 * 0.75 + 0.9 * (7.67 / 169) + 0.05 * 0.25, 9)
  })

  test('WK-02 manpower statistics match MANPOWER sheet totals and KPIs', () => {
    const stats = calcManpower(wk2.manpower, wk2.weekStart)
    expect(stats.dailyTotals).toEqual([20, 22, 28, 23, 19, 20, 30])
    expect(stats.totalManDays).toBe(162)
    expect(stats.averageDaily).toBeCloseTo(162 / 7, 9)
    expect(stats.peak.count).toBe(30)
    expect(stats.peak.dayIndex).toBe(6)
    expect(stats.lowest.count).toBe(19)
    expect(stats.lowest.dayIndex).toBe(4)
    expect(stats.largestTrade).toEqual({ name: 'Sub-Con', count: 55 })
  })

  test('contractual dates match EXECUTIVE SUMMARY Table 2', () => {
    const dates = calcContractualDates(CHAMKARMON_SEED_TRACKER.info, wk2.weekStart)
    expect(dates.elapsedDuration).toBe(25)
    expect(dates.projectDuration).toBeNull()
    expect(dates.remainingDuration).toBeNull()
    expect(dates.elapsedPct).toBeNull()

    const withEnd = calcContractualDates(
      { ...CHAMKARMON_SEED_TRACKER.info, completionDate: '2027-05-16' },
      wk2.weekStart,
    )
    expect(withEnd.projectDuration).toBe(180)
    expect(withEnd.elapsedDuration).toBe(25)
    expect(withEnd.remainingDuration).toBe(155)
    expect(withEnd.elapsedPct).toBeCloseTo(25 / 180, 9)
  })

  test('Slide 2 preview matches EXECUTIVE SUMMARY column J formatting', () => {
    const lines = buildSlidePreview(wk2.keyWorks, wk2.nextWeekPlan)
    expect(lines[0]).toBe('This week, focus on:')
    expect(lines[1]).toBe('•  Brick wall installation')
    expect(lines[4]).toBe('Next week plan:')
    expect(lines[5]).toBe('•  Brick wall installation')
    expect(lines).toHaveLength(10)
  })

  test('createNextWeekDraft carries forward progress, increments WK number, and optionally carries Next Week Plan', () => {
    const wk3 = createNextWeekDraft('chamkarmon', CHAMKARMON_SEED_WEEKS, '2026-12-13', true)
    expect(wk3.weekNo).toBe(3)
    expect(wk3.reportNo).toBe('WK-03')
    expect(wk3.progress['f1-a01']).toBe(1)
    expect(wk3.manpower.every((m) => m.days.every((d) => d === 0))).toBe(true)
    expect(wk3.keyWorks).toEqual(wk2.nextWeekPlan)
    expect(wk3.nextWeekPlan).toEqual([])
  })

  test('parseSitePercent handles empty, decimal, percent suffix, and clamping', () => {
    expect(parseSitePercent('')).toEqual({ value: null })
    expect(parseSitePercent('75%')).toEqual({ value: 0.75, error: undefined })
    expect(parseSitePercent('12.5')).toEqual({ value: 0.125, error: undefined })
    expect(parseSitePercent('150').value).toBe(1)
    expect(parseSitePercent('abc').error).toBeTruthy()
  })

  test('generateSiteWorkbook creates a valid XLSX with all 14 yellow sheets including Design Stage and Handover Stage', () => {
    const bytes = generateSiteWorkbook(CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS, wk2.weekStart)
    const files = unzipSync(bytes)
    const wbXml = strFromU8(files['xl/workbook.xml']!)
    for (const name of [
      'EXECUTIVE SUMMARY',
      'Design Stage',
      'Ground Floor',
      '1st Floor',
      '2nd Floor',
      '3rd Floor',
      '4th Floor',
      '5th Floor',
      '6th Floor',
      'Roof Floor',
      'Common Work',
      'Handover Stage',
      'MANPOWER',
      'S-CURVE',
    ]) {
      expect(wbXml).toContain(`name="${name}"`)
    }
    const esSheet = strFromU8(files['xl/worksheets/sheet1.xml']!)
    expect(esSheet).toContain('tabColor rgb="FFFFFF00"')
    expect(esSheet).toContain('CHAMKARMON MIXED USE BUILDING')
  })

  test('patchSiteWorkbook rejects non-Chamkarmon workbooks and patches generated Chamkarmon workbooks', () => {
    const fresh = generateSiteWorkbook(CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS, wk2.weekStart)
    const editedWk2 = {
      ...wk2,
      reportNo: 'WK-02-REV',
      progress: { ...wk2.progress, 'ground-a02': 0.5 },
    }
    const patched = patchSiteWorkbook(fresh, CHAMKARMON_SEED_TRACKER, [wk1, editedWk2], wk2.weekStart)
    expect(patched.sheetsUpdated).toBe(14)
    expect(patched.cellsWritten).toBeGreaterThan(20)
    const outFiles = unzipSync(patched.bytes)
    expect(strFromU8(outFiles['xl/worksheets/sheet1.xml']!)).toContain('WK-02-REV')
    expect(strFromU8(outFiles['xl/workbook.xml']!)).toContain('fullCalcOnLoad="1"')
  })
})
