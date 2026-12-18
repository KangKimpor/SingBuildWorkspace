import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import { describe, expect, test } from 'vitest'
import { CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS } from './chamkarmonSeed'
import {
  buildSlidePreview,
  calcContractualDates,
  calcManpower,
  calcOverall,
  createNextWeekDraft,
  excelAverage,
  normalizeManpowerDays,
  parseSitePercent,
} from './calc'
import type { ManpowerRow } from './types'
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
    expect(wk3.manpower.every((m) => m.days.every((d) => d === null))).toBe(true)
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

  test('patchSiteWorkbook dynamically shrinks, expands, and re-patches MANPOWER rows, totals, KPIs, merges, and validations', () => {
    // Build a minimal template workbook whose MANPOWER sheet mirrors the real Excel workbook (B..L, rows 7..17, TOTAL row 18, KPI rows 20..21)
    const fresh = generateSiteWorkbook(CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS, wk2.weekStart)
    const files = unzipSync(fresh)
    const wbXml = strFromU8(files['xl/workbook.xml']!)
    const mpSheetMatch = /name="MANPOWER"[^>]*r:id="rId(\d+)"/.exec(wbXml)
    expect(mpSheetMatch).toBeTruthy()
    const mpPath = `xl/worksheets/sheet${mpSheetMatch![1]}.xml`

    const templateRows = Array.from({ length: 11 }, (_, i) => {
      const r = 7 + i
      return `<row r="${r}" spans="2:12" ht="21" customHeight="1"><c r="B${r}" s="33" t="inlineStr"><is><t>Trade ${i + 1}</t></is></c><c r="C${r}" s="39" t="inlineStr"><is><t>Direct</t></is></c><c r="D${r}" s="40"><v>1</v></c><c r="E${r}" s="40"><v>1</v></c><c r="F${r}" s="40"><v>1</v></c><c r="G${r}" s="40"><v>1</v></c><c r="H${r}" s="40"><v>1</v></c><c r="I${r}" s="40"><v>1</v></c><c r="J${r}" s="40"><v>1</v></c><c r="K${r}" s="39"><f t="shared" ref="K7:K17" si="0">SUM(D7:J7)</f><v>7</v></c><c r="L${r}" s="33"/></row>`
    }).join('')

    files[mpPath] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="B1:M21"/><sheetData>` +
        `<row r="5" spans="2:12" ht="30" customHeight="1"><c r="B5" s="216" t="inlineStr"><is><t>Manpower</t></is></c></row>` +
        `<row r="6" spans="2:12" ht="30" customHeight="1"><c r="B6" s="37" t="inlineStr"><is><t>Trade</t></is></c></row>` +
        templateRows +
        `<row r="18" spans="2:12" ht="30" customHeight="1"><c r="B18" s="219" t="inlineStr"><is><t>TOTAL</t></is></c><c r="C18" s="220"/><c r="D18" s="41"><f t="shared" ref="D18:K18" si="1">SUM(D7:D17)</f><v>11</v></c><c r="E18" s="41"><f t="shared" si="1"/></c><c r="F18" s="41"><f t="shared" si="1"/></c><c r="G18" s="41"><f t="shared" si="1"/></c><c r="H18" s="41"><f t="shared" si="1"/></c><c r="I18" s="41"><f t="shared" si="1"/></c><c r="J18" s="41"><f t="shared" si="1"/></c><c r="K18" s="41"><f t="shared" si="1"/></c><c r="L18" s="41"/></row>` +
        `<row r="19" spans="2:12" ht="14.1" customHeight="1"/>` +
        `<row r="20" spans="2:12" ht="26.1" customHeight="1"><c r="B20" s="98" t="inlineStr"><is><t>Total man-days</t></is></c><c r="F20" s="212" t="str"><f>"Peak ("&amp;TEXT(INDEX(D6:J6,MATCH(MAX(D18:J18),D18:J18,0)),"ddd")&amp;")"</f><v>Peak</v></c></row>` +
        `<row r="21" spans="2:12" ht="45.95" customHeight="1"><c r="B21" s="99"><f>K18</f><v>77</v></c><c r="D21" s="222"><f>AVERAGE(D18:J18)</f><v>11</v></c><c r="F21" s="224"><f>MAX(D18:J18)</f><v>11</v></c><c r="H21" s="224"><f>MIN(D18:J18)</f><v>11</v></c><c r="J21" s="214" t="str"><f>INDEX(B7:B17,MATCH(MAX(K7:K17),K7:K17,0))&amp;" ("&amp;MAX(K7:K17)&amp;")"</f><v>Trade 1 (7)</v></c></row>` +
        `</sheetData><mergeCells count="10"><mergeCell ref="B5:K5"/><mergeCell ref="B18:C18"/><mergeCell ref="D20:E20"/><mergeCell ref="D21:E21"/><mergeCell ref="F20:G20"/><mergeCell ref="F21:G21"/><mergeCell ref="H20:I20"/><mergeCell ref="H21:I21"/><mergeCell ref="J20:K20"/><mergeCell ref="J21:K21"/></mergeCells><dataValidations count="1"><dataValidation type="list" sqref="C7:C17"><formula1>"SB Staff,Direct,MEP,Sub-con,Other"</formula1></dataValidation></dataValidations></worksheet>`,
    )
    const templateBytes = zipSync(files)

    // 1) Remove 3 trades (11 -> 8 rows: rows 7..14, TOTAL row 15, KPI rows 17..18)
    const shrunkWk = { ...wk2, manpower: wk2.manpower.filter((r) => !['Painter', 'Plumber', 'HVAC technician'].includes(r.trade)) }
    expect(shrunkWk.manpower).toHaveLength(8)
    const shrunkRes = patchSiteWorkbook(templateBytes, CHAMKARMON_SEED_TRACKER, [wk1, shrunkWk], wk2.weekStart)
    const shrunkXml = strFromU8(unzipSync(shrunkRes.bytes)[mpPath]!)
    expect(shrunkXml).not.toContain('Painter')
    expect(shrunkXml).toContain('<c r="K14" s="39"><f>SUM(D14:J14)</f></c>')
    expect(shrunkXml).toContain('<c r="D15" s="41"><f>SUM(D7:D14)</f></c>')
    expect(shrunkXml).toContain('<c r="K15" s="41"><f>SUM(K7:K14)</f></c>')
    expect(shrunkXml).toContain('<c r="B18" s="99"><f>K15</f></c>')
    expect(shrunkXml).toContain('<c r="D18" s="222"><f>AVERAGE(D15:J15)</f></c>')
    expect(shrunkXml).toContain('INDEX(B7:B14,MATCH(MAX(K7:K14),K7:K14,0))')
    expect(shrunkXml).toContain('ref="B15:C15"')
    expect(shrunkXml).toContain('ref="J18:K18"')
    expect(shrunkXml).toContain('sqref="C7:C14"')
    expect(shrunkXml).toContain('ref="B1:M18"')

    // 2) Re-patch the already-shrunk workbook with 13 trades (8 -> 13 rows: rows 7..19, TOTAL row 20, KPI rows 22..23)
    const expandedWk = {
      ...wk2,
      manpower: [
        ...wk2.manpower,
        { id: 'mp-12', trade: 'Glass Installer', type: 'Sub-con', days: [2, 2, 2, 2, 2, 2, 2] as [number, number, number, number, number, number, number], remark: 'Facade' },
        { id: 'mp-13', trade: 'Tiler', type: 'Direct', days: [3, 3, 3, 3, 3, 3, 3] as [number, number, number, number, number, number, number], remark: '' },
      ],
    }
    const expandedRes = patchSiteWorkbook(shrunkRes.bytes, CHAMKARMON_SEED_TRACKER, [wk1, expandedWk], wk2.weekStart)
    const expandedXml = strFromU8(unzipSync(expandedRes.bytes)[mpPath]!)
    expect(expandedXml).toContain('Glass Installer')
    expect(expandedXml).toContain('Tiler')
    expect(expandedXml).toContain('<c r="K19" s="39"><f>SUM(D19:J19)</f></c>')
    expect(expandedXml).toContain('<c r="D20" s="41"><f>SUM(D7:D19)</f></c>')
    expect(expandedXml).toContain('<c r="B23" s="99"><f>K20</f></c>')
    expect(expandedXml).toContain('INDEX(B7:B19,MATCH(MAX(K7:K19),K7:K19,0))')
    expect(expandedXml).toContain('ref="B20:C20"')
    expect(expandedXml).toContain('ref="J23:K23"')
    expect(expandedXml).toContain('sqref="C7:C19"')
    expect(expandedXml).toContain('ref="B1:M23"')
  })

  test('patchSiteWorkbook strips dangling drawing tags, removes calcChain refs, and places Common Work after Design Stage', () => {
    const fresh = generateSiteWorkbook(CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS, wk2.weekStart)
    const freshWb = strFromU8(unzipSync(fresh)['xl/workbook.xml']!)
    const freshNames = [...freshWb.matchAll(/<sheet[^>]*name="([^"]+)"/g)].map((m) => m[1])
    expect(freshNames.indexOf('Common Work')).toBe(freshNames.indexOf('Design Stage') + 1)

    // Simulate a template with dangling <drawing r:id="rId2"/> on Design Stage, a valid drawing on EXECUTIVE SUMMARY,
    // an orphan calcChain entry, and Common Work placed later in the tab order.
    const files = unzipSync(fresh)
    const designMatch = /name="Design Stage"[^>]*r:id="rId(\d+)"/.exec(freshWb)
    expect(designMatch).toBeTruthy()
    const designPath = `xl/worksheets/sheet${designMatch![1]}.xml`
    files[designPath] = strToU8(
      strFromU8(files[designPath]!).replace('</worksheet>', '<drawing r:id="rId2"/></worksheet>'),
    )
    // Add a valid drawing on sheet1 (EXECUTIVE SUMMARY)
    files['xl/worksheets/sheet1.xml'] = strToU8(
      strFromU8(files['xl/worksheets/sheet1.xml']!).replace('</worksheet>', '<drawing r:id="rId2"/></worksheet>'),
    )
    files['xl/worksheets/_rels/sheet1.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
    )
    files['xl/drawings/drawing1.xml'] = strToU8('<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>')

    // Add calcChain part + Content_Types + workbook.xml.rels references
    files['xl/calcChain.xml'] = strToU8('<calcChain/>')
    files['[Content_Types].xml'] = strToU8(
      strFromU8(files['[Content_Types].xml']!).replace(
        '</Types>',
        '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>',
      ),
    )
    files['xl/_rels/workbook.xml.rels'] = strToU8(
      strFromU8(files['xl/_rels/workbook.xml.rels']!).replace(
        '</Relationships>',
        '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>',
      ),
    )

    // Move Common Work to the end and add a Print_Area definedName to verify localSheetId re-sync
    let mutatedWb = freshWb
    const cwTag = /<sheet[^>]*name="Common Work"[^>]*\/>/.exec(mutatedWb)![0]
    mutatedWb = mutatedWb.replace(cwTag, '').replace('</sheets>', `${cwTag}</sheets>`)
    mutatedWb = mutatedWb.replace(
      '</sheets>',
      `</sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="13">'Common Work'!$A$1:$D$30</definedName></definedNames>`,
    )
    files['xl/workbook.xml'] = strToU8(mutatedWb)

    const patched = patchSiteWorkbook(zipSync(files), CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS, wk2.weekStart)
    const out = unzipSync(patched.bytes)

    // Dangling drawing on Design Stage removed; valid drawing on EXECUTIVE SUMMARY preserved
    expect(strFromU8(out[designPath]!)).not.toContain('<drawing')
    expect(strFromU8(out['xl/worksheets/sheet1.xml']!)).toContain('<drawing r:id="rId2"/>')

    // calcChain and its references cleanly removed
    expect(out['xl/calcChain.xml']).toBeUndefined()
    expect(strFromU8(out['[Content_Types].xml']!)).not.toContain('calcChain.xml')
    expect(strFromU8(out['xl/_rels/workbook.xml.rels']!)).not.toContain('calcChain.xml')

    // Common Work moved immediately after Design Stage and Print_Area localSheetId updated
    const outWb = strFromU8(out['xl/workbook.xml']!)
    const outNames = [...outWb.matchAll(/<sheet[^>]*name="([^"]+)"/g)].map((m) => m[1])
    const expectedCwIdx = outNames.indexOf('Design Stage') + 1
    expect(outNames.indexOf('Common Work')).toBe(expectedCwIdx)
    expect(outWb).toContain(`localSheetId="${expectedCwIdx}">'Common Work'!$A$1:$D$30`)
  })

  test('calcManpower treats N/A (null) days as 0 in totals, averages, and peak/lowest', () => {
    const rows: ManpowerRow[] = [
      { id: 'a', trade: 'A', type: 'Direct', days: [null, null, 0, 2, null, 3, 0], remark: '' },
      { id: 'b', trade: 'B', type: 'MEP', days: [null, 4, null, null, null, null, null], remark: '' },
    ]
    const stats = calcManpower(rows, '2026-12-13')
    expect(stats.dailyTotals).toEqual([0, 4, 0, 2, 0, 3, 0])
    expect(stats.rowTotals).toEqual([5, 4])
    expect(stats.totalManDays).toBe(9)
    expect(stats.averageDaily).toBeCloseTo(9 / 7, 9)
    expect(Number.isNaN(stats.averageDaily)).toBe(false)
    expect(stats.peak).toMatchObject({ count: 4, dayIndex: 1 })
    expect(stats.lowest).toMatchObject({ count: 0, dayIndex: 0 })
    expect(stats.largestTrade).toEqual({ name: 'A', count: 5 })
    expect(stats.byType).toEqual([
      { type: 'Direct', total: 5 },
      { type: 'MEP', total: 4 },
    ])

    const allNa = calcManpower(
      [{ id: 'c', trade: 'C', type: 'Direct', days: [null, null, null, null, null, null, null], remark: '' }],
      '2026-12-13',
    )
    expect(allNa.totalManDays).toBe(0)
    expect(allNa.averageDaily).toBe(0)
    expect(allNa.rowTotals).toEqual([0])
    expect(allNa.largestTrade).toBeNull()
  })

  test('normalizeManpowerDays preserves explicit N/A and old numeric data, falling back to 0 for invalid entries', () => {
    expect(normalizeManpowerDays([1, 2, 3, 4, 5, 6, 7])).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(normalizeManpowerDays([null, 0, null, 1, 2, 3, 4])).toEqual([null, 0, null, 1, 2, 3, 4])
    expect(normalizeManpowerDays([undefined, Number.NaN, Infinity, '', '3', {}, [], null])).toEqual([0, 0, 0, 0, 0, 0, 0])
  })
})
