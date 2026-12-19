import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, test } from 'vitest'
import type { SiteTracker, SiteWeek } from './types'
import { patchSiteWorkbook, shiftFormulaRowRefs, unshareFormulas } from './workbookExport'

const worksheet = (rows: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`

describe('unshareFormulas', () => {
  test('expands master and shifts relative/absolute/mixed/range/sheet-qualified references', () => {
    const xml = worksheet(
      `<row r="27"><c r="C27"><f t="shared" ref="C27:D28" si="0">A1+$A1+A$1+$A$1+SUM(B2:C5)+'Ground Floor'!D5+Sheet1!A1</f><v>0</v></c></row>` +
        `<row r="28"><c r="C28"><f t="shared" si="0"/><v>0</v></c><c r="D28"><f t="shared" si="0"/><v>0</v></c></row>`,
    )
    const out = unshareFormulas(xml)

    expect(out).not.toContain('t="shared"')
    expect(out).not.toContain('si="0"')
    expect(out).not.toContain('ref="C27:D28"')
    expect(out).toContain('<c r="C27"><f>A1+$A1+A$1+$A$1+SUM(B2:C5)+\'Ground Floor\'!D5+Sheet1!A1</f><v>0</v></c>')
    // Child C28: row +1, col +0
    expect(out).toContain('<c r="C28"><f>A2+$A2+A$1+$A$1+SUM(B3:C6)+\'Ground Floor\'!D6+Sheet1!A2</f><v>0</v></c>')
    // Child D28: row +1, col +1
    expect(out).toContain('<c r="D28"><f>B2+$A2+B$1+$A$1+SUM(C3:D6)+\'Ground Floor\'!E6+Sheet1!B2</f><v>0</v></c>')
  })

  test('leaves strings, function names, booleans and defined names untouched, and handles XML entities', () => {
    const xml = worksheet(
      `<row r="27"><c r="C27"><f t="shared" ref="C27:C28" si="1">IF(AND(A1="A1",A1&lt;&gt;"x""y"),LOG10(A1)+ATAN2(A1,B2),IF(A1=TRUE,FALSE,N(A1)))&amp;"A1"</f></c></row>` +
        `<row r="28"><c r="C28"><f t="shared" si="1"/></c></row>`,
    )
    const out = unshareFormulas(xml)

    expect(out).not.toContain('t="shared"')
    expect(out).toContain(
      '<c r="C28"><f>IF(AND(A2=&quot;A1&quot;,A2&lt;&gt;&quot;x&quot;&quot;y&quot;),LOG10(A2)+ATAN2(A2,B3),IF(A2=TRUE,FALSE,N(A2)))&amp;&quot;A1&quot;</f></c>',
    )
  })

  test('expands a realistic multi-child group, removes empty-tag children, and leaves array/dataTable formulas alone', () => {
    const xml = worksheet(
      `<row r="26"><c r="G26" t="str"><f t="shared" ref="G26:G28" si="0">IF(OR(D26="",F26=""),"",D26-F26)</f><v/></c></row>` +
        `<row r="27"><c r="G27" t="str"><f t="shared" si="0"></f><v/></c></row>` +
        `<row r="28"><c r="G28" t="str"><f t="shared" si="0"/><v/></c></row>` +
        `<row r="29"><c r="A29"><f t="array" ref="A29:A30">1+1</f><v>2</v></c><c r="B29"><f t="dataTable" dt2D="1" ref="B29">0</f><v>0</v></c></row>`,
    )
    const out = unshareFormulas(xml)

    expect(out).not.toContain('t="shared"')
    expect(out).toContain('<c r="G26" t="str"><f>IF(OR(D26="",F26=""),"",D26-F26)</f><v/></c>')
    expect(out).toContain(
      '<c r="G27" t="str"><f>IF(OR(D27=&quot;&quot;,F27=&quot;&quot;),&quot;&quot;,D27-F27)</f><v/></c>',
    )
    expect(out).toContain(
      '<c r="G28" t="str"><f>IF(OR(D28=&quot;&quot;,F28=&quot;&quot;),&quot;&quot;,D28-F28)</f><v/></c>',
    )
    expect(out).toContain('<c r="A29"><f t="array" ref="A29:A30">1+1</f><v>2</v></c>')
    expect(out).toContain('<c r="B29"><f t="dataTable" dt2D="1" ref="B29">0</f><v>0</v></c>')
  })

  test('removes orphaned shared children while keeping the cell and its value', () => {
    const xml = worksheet(
      `<row r="28"><c r="C28" t="str"><f t="shared" si="9"/><v>keep</v></c><c r="D28"><f t="shared" si="8"></f></c></row>`,
    )
    const out = unshareFormulas(xml)

    expect(out).not.toContain('<f')
    expect(out).toContain('<c r="C28" t="str"><v>keep</v></c>')
    expect(out).toContain('<c r="D28"></c>')
  })

  test('returns bit-identical XML when no shared formulas exist, and turns shifted refs out of bounds into #REF!', () => {
    const plain = worksheet('<row r="1"><c r="A1"><f>B1+1</f></c></row>')
    expect(unshareFormulas(plain)).toBe(plain)

    const xml = worksheet(
      `<row r="1"><c r="A1"><f t="shared" ref="A1:A2" si="0">A1+B1</f></c></row>` +
        `<row r="2"><c r="A2"><f t="shared" si="0"/></c></row>`,
    )
    const out = unshareFormulas(xml)
    // Master A1 unchanged; child A2 shifts refs down to A2+B2 (inside bounds).
    expect(out).toContain('<c r="A2"><f>A2+B2</f></c>')

    const up = worksheet(
      `<row r="1"><c r="A1"><f t="shared" si="0"/></c></row>` +
        `<row r="2"><c r="A2"><f t="shared" ref="A1:A2" si="0">A1+1</f></c></row>`,
    )
    expect(unshareFormulas(up)).toContain('<c r="A1"><f>#REF!+1</f></c>')
  })
})

describe('patchSiteWorkbook shared-formula handling', () => {
  test('end-to-end patch overwrites a shared master and still leaves no shared formulas or orphaned children', () => {
    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      `<sheet name="EXECUTIVE SUMMARY" sheetId="1" r:id="rId1"/>` +
      `<sheet name="Ground Floor" sheetId="2" r:id="rId2"/>` +
      `<sheet name="MANPOWER" sheetId="3" r:id="rId3"/>` +
      `<sheet name="S-CURVE" sheetId="4" r:id="rId4"/>` +
      `</sheets></workbook>`
    const relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>` +
      `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>` +
      `</Relationships>`

    const scXml = worksheet(
      `<row r="26">` +
        `<c r="B26" s="1"><v>0</v></c><c r="C26" s="1"><v>0</v></c><c r="D26" s="1"><v>0</v></c>` +
        `<c r="F26" s="2"><f t="shared" ref="F26:F30" si="0">IF(E26="","",E26-D26)</f><v>0</v></c>` +
        `<c r="G26"><f t="shared" ref="G26:G28" si="1">E26-D26</f><v>0</v></c>` +
        `</row>` +
        `<row r="27">` +
        `<c r="B27"><v>0</v></c><c r="C27"><v>0</v></c><c r="D27"><v>0</v></c>` +
        `<c r="F27" s="2"><f t="shared" si="0"/><v>0</v></c>` +
        `<c r="G27"><f t="shared" si="1"/><v>0</v></c>` +
        `</row>` +
        `<row r="28">` +
        `<c r="B28"><v>0</v></c><c r="C28"><v>0</v></c><c r="D28"><v>0</v></c>` +
        `<c r="F28" s="2"><f t="shared" si="0"/><v>0</v></c>` +
        `<c r="G28"><f t="shared" si="1"/><v>0</v></c>` +
        `</row>` +
        `<row r="29">` +
        `<c r="F29" s="2"><f t="shared" si="0"/><v>0</v></c>` +
        `</row>` +
        `<row r="30">` +
        `<c r="F30" s="2"><f t="shared" si="0"/><v>0</v></c>` +
        `</row>`,
    )

    // Minimal MANPOWER with a shared SUM across the TOTAL row (D9:K9) plus one trade row.
    const mpXml = worksheet(
      `<row r="6"><c r="B6" t="inlineStr"><is><t>Trade</t></is></c></row>` +
        `<row r="7"><c r="B7" s="1" t="inlineStr"><is><t>Trade 1</t></is></c><c r="D7" s="2"><v>1</v></c><c r="K7" s="2"><f t="shared" ref="K7:K8" si="0">SUM(D7:J7)</f><v>1</v></c></row>` +
        `<row r="8"><c r="B8" s="1" t="inlineStr"><is><t>Trade 2</t></is></c><c r="D8" s="2"><v>2</v></c><c r="K8" s="2"><f t="shared" si="0"/><v>2</v></c></row>` +
        `<row r="9"><c r="B9" s="3" t="inlineStr"><is><t>TOTAL</t></is></c>` +
        `<c r="D9" s="4"><f t="shared" ref="D9:K9" si="1">SUM(D7:D8)</f><v>3</v></c>` +
        `<c r="E9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="F9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="G9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="H9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="I9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="J9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `<c r="K9" s="4"><f t="shared" si="1"/><v>0</v></c>` +
        `</row>`,
    )

    const files = {
      'xl/workbook.xml': strToU8(workbookXml),
      'xl/_rels/workbook.xml.rels': strToU8(relsXml),
      'xl/worksheets/sheet1.xml': strToU8(worksheet('')),
      'xl/worksheets/sheet2.xml': strToU8(worksheet('')),
      'xl/worksheets/sheet3.xml': strToU8(mpXml),
      'xl/worksheets/sheet4.xml': strToU8(scXml),
    }

    const tracker: SiteTracker = {
      projectId: 'chamkarmon',
      info: {
        projectTitle: 'X',
        location: '',
        architect: '',
        contractor: '',
        scope: '',
        workAreas: '',
        commenceDate: '2026-11-17',
        completionDate: '',
        preparedBy: '',
        checkedBy: '',
        approvedBy: '',
        stageWeights: { design: 0.05, construction: 0.9, handover: 0.05 },
      },
      structure: {
        floors: [
          {
            id: 'ground',
            sheetName: 'Ground Floor',
            shortLabel: 'GF',
            activityWeight: 1,
            summaryRow: 5,
            categories: [],
          },
        ],
      },
      updatedAt: '2026-12-13T00:00:00.000Z',
      updatedBy: null,
    }
    const mkWeek = (weekNo: number, weekStart: string, actualPct: number): SiteWeek => ({
      projectId: 'chamkarmon',
      weekStart,
      weekNo,
      reportNo: `WK-0${weekNo}`,
      progress: {},
      manpower: [],
      keyWorks: [],
      nextWeekPlan: [],
      plannedPct: null,
      actualPct,
      designPct: 0,
      handoverPct: 0,
      updatedAt: '2026-12-13T00:00:00.000Z',
      updatedBy: null,
    })
    const weeks = [
      mkWeek(1, '2026-11-29', 0.05),
      mkWeek(2, '2026-12-06', 0.055),
      mkWeek(3, '2026-12-13', 0.0613),
    ]

    const result = patchSiteWorkbook(zipSync(files), tracker, weeks, '2026-12-13')
    const outFiles = unzipSync(result.bytes)
    const scOut = strFromU8(outFiles['xl/worksheets/sheet4.xml']!)
    const mpOut = strFromU8(outFiles['xl/worksheets/sheet3.xml']!)

    // No shared formulas remain and every remaining <f> tag is a standalone bare <f>.
    expect(scOut).not.toContain('t="shared"')
    expect(scOut).not.toContain(' si="')
    expect(mpOut).not.toContain('t="shared"')
    for (const xml of [scOut, mpOut]) {
      const fTags = [...xml.matchAll(/<f\b[^>]*>/g)].map((m) => m[0])
      expect(fTags.length).toBeGreaterThan(0)
      for (const tag of fTags) expect(tag).toBe('<f>')
    }

    // F26 was the shared master and got overwritten by the patch (plannedPct = null => empty cell).
    expect(scOut).toContain('<c r="F26" s="2"/>')
    expect(scOut).toContain('<c r="F27" s="2"/>')
    // Children outside the patched rows materialized with shifted standalone formulas.
    expect(scOut).toContain('<c r="F29" s="2"><f>IF(E29=&quot;&quot;,&quot;&quot;,E29-D29)</f></c>')
    expect(scOut).toContain('<c r="F30" s="2"><f>IF(E30=&quot;&quot;,&quot;&quot;,E30-D30)</f></c>')
    expect(scOut).toContain('<c r="G27"><f>E27-D27</f></c>')
    expect(scOut).toContain('<c r="G28"><f>E28-D28</f></c>')

    // MANPOWER rebuilt rows are standalone too.
    expect(mpOut).not.toContain('t="shared"')
  })
})

describe('shiftFormulaRowRefs (MANPOWER tail formulas)', () => {
  test('adds a trade without pulling the TOTAL row into trade ranges', () => {
    // 11 trades (7..17), TOTAL 18 -> 12 trades (7..18), TOTAL 19
    expect(shiftFormulaRowRefs('INDEX(B7:B17,MATCH(MAX(K7:K17),K7:K17,0))', 18, 19, 17, 18)).toBe(
      'IF(MAX(K7:K18)=0,"—",INDEX(B7:B18,MATCH(MAX(K7:K18),K7:K18,0)))',
    )
    expect(shiftFormulaRowRefs('AVERAGE(D18:J18)', 18, 19, 17, 18)).toBe('AVERAGE(D19:J19)')
    expect(shiftFormulaRowRefs('K18', 18, 19, 17, 18)).toBe('K19')
  })
  test('heals ranges that already include the TOTAL row', () => {
    const broken = 'IF(MAX(K7:K18)=0,"—",INDEX(B7:B19,MATCH(MAX(K7:K19),K7:K19,0))&" ("&MAX(K7:K19)&")")'
    expect(shiftFormulaRowRefs(broken, 19, 19, 18, 18)).toBe(
      'IF(MAX(K7:K18)=0,"—",INDEX(B7:B18,MATCH(MAX(K7:K18),K7:K18,0))&" ("&MAX(K7:K18)&")")',
    )
  })
})
