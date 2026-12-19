import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { columnNumber, excelSerial, exportToWorkbook, runText, shiftFormula, updatedName } from './workbookExport'
import { findColumns } from './workbookColumns'
import type { MatItem } from './types'

const s = (ref: string, text: string, style = 1) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${text}</t></is></c>`
/** A two-row material sheet: headers in rows 6 and 7 the way the workbooks write them, materials in rows 9 and 10. */
function workbook(pkg = 'BP04') {
  const sheet = `<worksheet><sheetData>
<row r="3">${s('A3', `PACKAGE : ${pkg}`)}</row>
<row r="6">${s('A6', 'No')}${s('B6', 'Person In Charge')}${s('D6', 'Material Code ')}${s('E6', 'Description ')}${s('S6', 'Procurement ')}${s('X6', 'Total Quantity ')}${s('AE6', 'PM TEAM REMARKS')}${s('AL6', 'LAST UPDATED')}</row>
<row r="7">${s('S7', 'Plan Place Order')}${s('T7', 'Actual Place Order')}${s('W7', 'Remarks')}${s('Y7', 'Total Quantity (By QS)')}${s('AB7', 'On site Quantity ')}${s('AC7', 'Remaining Quantity ')}</row>
<row r="9" spans="1:38">${s('A9', '1.1')}${s('B9', 'Dara')}${s('D9', 'ST-01')}${s('E9', 'Stone')}<c r="S9" s="2"><v>46000</v></c>${s('T9', '-/-', 3)}<c r="Y9"><v>10</v></c><c r="AC9"><f t="shared" ref="AC9:AC10" si="0">Y9-AB9</f><v>10</v></c></row>
<row r="10">${s('A10', '1.2')}${s('D10', 'ST-02')}${s('E10', 'Marble')}<c r="Y10"><v>4</v></c><c r="AC10"><f t="shared" si="0"/><v>4</v></c></row>
</sheetData><mergeCells count="1"><mergeCell ref="S6:W6"/></mergeCells></worksheet>`
  return zipSync({
    '[Content_Types].xml': strToU8('<Types><Override PartName="/xl/calcChain.xml" ContentType="x"/></Types>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="ID Material" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="1"/></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Target="calcChain.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
    'xl/calcChain.xml': strToU8('<calcChain><c r="AC9"/></calcChain>'),
    'xl/styles.xml': strToU8('<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="d\\-mmm\\-yy"/></numFmts><cellXfs count="4"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/><xf numFmtId="164" fontId="0"/><xf numFmtId="0" fontId="0" fillId="5"/></cellXfs></styleSheet>'),
    'xl/media/image1.png': new Uint8Array([137, 80, 78, 71]),
  })
}
const item = (id: string, pos: number, code: string, description: string, edits: MatItem['edits']): MatItem =>
  ({ id, package: 'bp04', sheet: 'id', pos, kind: 'item', data: { cols: { code, description }, cells: {} }, edits, updatedAt: '2026-11-25T03:00:00Z' })
const sheetOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']!)

test('writes the app changes into their cells and leaves everything else as it was', () => {
  const items = [
    item('a', 9, 'ST-01', 'Stone', { pic: 'Sokha', poActual: '2026-11-24', onsite: 3, remaining: 7 }),
    item('b', 99, 'ST-02', 'Marble', { poPlan: 'TBC' }), // moved: found by code and description
    item('c', 11, 'XX-9', 'Gone', { pic: 'Dara' }),
  ]
  const remarks = { 'a:purchase:2026-11-22': 'PO sent', 'a:pm:2026-11-15': 'Chased consultant', 'a:pm:2026-11-08': 'Too old' }
  const res = exportToWorkbook(workbook(), 'bp04', items, remarks, '2026-11-22', '2026-11-15')
  const xml = sheetOf(res.bytes), files = unzipSync(res.bytes)
  expect(xml).toContain('<c r="B9" s="1" t="inlineStr"><is><t xml:space="preserve">Sokha</t></is></c>')
  expect(xml).toContain(`<c r="AB9"><v>3</v></c>`)
  expect(xml).toContain('<t xml:space="preserve">PO sent</t>')
  expect(xml).toContain('<t xml:space="preserve">Chased consultant</t>')
  expect(xml).not.toContain('Too old')
  // A cell the row did not have takes the column's style from the row above.
  expect(xml).toContain('<c r="S10" s="2" t="inlineStr"><is><t xml:space="preserve">TBC</t></is></c>')
  // The overwritten cell led a shared formula: the next cell gets the formula written out for its own row.
  expect(xml).toContain('<c r="AC9"><v>7</v></c>')
  expect(xml).toContain('<c r="AC10"><f>Y10-AB10</f><v>4</v></c>')
  // A date in a text-styled cell gets a copy of that style with the column's date format; fill kept.
  expect(xml).toContain(`<c r="T9" s="4"><v>${excelSerial('2026-11-24')}</v></c>`)
  expect(strFromU8(files['xl/styles.xml']!)).toContain('<cellXfs count="6">')
  expect(strFromU8(files['xl/styles.xml']!)).toContain('<xf numFmtId="15" applyNumberFormat="1" fontId="0" fillId="5"/>') // no real date in T yet: Excel's d-mmm-yy
  // Last updated: the day of the material's last edit, on every row that changed.
  expect(xml).toContain(`<c r="AL9" s="5"><v>${excelSerial('2026-11-25')}</v></c>`)
  expect(xml).toContain(`<c r="AL10" s="5"><v>${excelSerial('2026-11-25')}</v></c>`)
  expect(xml).toContain('<row r="9">')
  expect(res).toMatchObject({ materials: 2, notFound: ['BP04 ID Material · XX-9 Gone'], photos: 0 })
  expect(files['xl/calcChain.xml']).toBeUndefined()
  expect(strFromU8(files['xl/_rels/workbook.xml.rels']!)).not.toContain('calcChain')
  expect(strFromU8(files['xl/workbook.xml']!)).toContain('fullCalcOnLoad="1"')
  expect(files['xl/media/image1.png']).toEqual(new Uint8Array([137, 80, 78, 71]))
})

test('a value the workbook already has is not counted, and another package is refused', () => {
  const same = exportToWorkbook(workbook(), 'bp04', [item('a', 9, 'ST-01', 'Stone', { pic: 'Dara' })], {}, '2026-11-22', '2026-11-15')
  expect(same.cells).toBe(0)
  expect(() => exportToWorkbook(workbook('BP03'), 'bp04', [], {}, '2026-11-22', '2026-11-15')).toThrow('This is the BP03 workbook')
  expect(() => exportToWorkbook(new Uint8Array([1, 2, 3]), 'bp04', [], {}, '2026-11-22', '2026-11-15')).toThrow('not an Excel workbook')
})

test('formula references move with the cell; absolute parts and quoted text stay', () => {
  expect(shiftFormula('IF(N(Y9)=0,"",1-AG9)', 2, 0)).toBe('IF(N(Y11)=0,"",1-AG11)')
  expect(shiftFormula('SUBTOTAL(1,AF$9:AF39)+$A1&"B2"', 1, 1)).toBe('SUBTOTAL(1,AG$9:AG40)+$A2&"B2"')
})

test('the downloaded file carries today\'s date', () => {
  expect(updatedName('SB_SCC_TPMCD_BP04_MAT_LIST_SUBMISSION_PROCUREMENT_21_11_26.xlsx', '2026-11-26')).toBe('SB_SCC_TPMCD_BP04_MAT_LIST_SUBMISSION_PROCUREMENT_26_11_26.xlsx')
  expect(updatedName('bp04.xlsx', '2026-11-26')).toBe('bp04_26_11_26.xlsx')
})

/** A one-material workbook whose text lives in sharedStrings.xml, as Excel writes it. */
function sharedWorkbook(cells: string, strings: string[]) {
  const sheet = `<worksheet><sheetData><row r="6"><c r="D6" t="s"><v>0</v></c><c r="E6" t="s"><v>1</v></c><c r="I6" t="s"><v>2</v></c><c r="S6" t="s"><v>3</v></c></row>`
    + `<row r="7"><c r="S7" t="s"><v>4</v></c><c r="Y7" t="s"><v>5</v></c></row><row r="9">${cells}</row></sheetData><mergeCells><mergeCell ref="S6:T6"/></mergeCells></worksheet>`
  const si = ['Material Code', 'Description', 'Specification', 'Procurement', 'Plan Place Order', 'Total Quantity (By QS)', ...strings]
    .map((t) => `<si>${t.startsWith('<') ? t : `<t>${t}</t>`}</si>`).join('')
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="ID Material" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
    'xl/sharedStrings.xml': strToU8(`<sst>${si}</sst>`),
  })
}

test('rows are found through shared strings with rich runs, phonetic guides and empty runs', () => {
  // Code "ST-01" split over two runs with an empty run between; the description carries a phonetic guide.
  const book = sharedWorkbook('<c r="D9" t="s"><v>6</v></c><c r="E9" t="s"><v>7</v></c><c r="Y9" t="s"><v>8</v></c>', [
    '<r><t>ST-</t></r><r><t xml:space="preserve"/></r><r><t>01</t></r>', '<t>Stone</t><rPh sb="0" eb="1"><t>ストーン</t></rPh>', '10',
  ])
  const res = exportToWorkbook(book, 'bp04', [item('a', 9, 'ST-01', 'Stone', { total: 10, spec: '2026-11-24 & <rev B>\u0007', poPlan: '2026-12-01' })], {}, '2026-11-22', '2026-11-15')
  const xml = sheetOf(res.bytes)
  expect(res.notFound).toEqual([])
  // "10" stored as text becomes the number 10.
  expect(xml).toContain('<c r="Y9"><v>10</v></c>')
  // An ISO date in a text column stays text; XML is escaped and the control character dropped.
  expect(xml).toContain('<c r="I9" t="inlineStr"><is><t xml:space="preserve">2026-11-24 &amp; &lt;rev B&gt;</t></is></c>')
  expect(xml).toContain(`<c r="S9"><v>${excelSerial('2026-12-01')}</v></c>`)
})

test('clearing a value empties the cell, and nothing is zipped when the workbook already matches', () => {
  const book = sharedWorkbook('<c r="D9" t="s"><v>6</v></c><c r="E9" t="s"><v>7</v></c><c r="S9" s="3"><v>46000</v></c>', ['ST-01', 'Stone'])
  const cleared = exportToWorkbook(book, 'bp04', [item('a', 9, 'ST-01', 'Stone', { poPlan: '' })], {}, '2026-11-22', '2026-11-15')
  expect(sheetOf(cleared.bytes)).toContain('<c r="S9" s="3"/>')
  const none = exportToWorkbook(book, 'bp04', [item('a', 9, 'ST-01', 'Stone', { poPlan: '2025-12-09' })], {}, '2026-11-22', '2026-11-15')
  expect(none.cells).toBe(0)
  expect(none.bytes.length).toBe(0)
})

test('shared formulas keep sheet names and dollar signs when written out', () => {
  expect(shiftFormula("BP04!A9+'Sheet 2'!B9&\"C9\"", 1, 0)).toBe("BP04!A10+'Sheet 2'!B10&\"C9\"")
  expect(shiftFormula('$A$1+$B9+C$2', 3, 1)).toBe('$A$1+$B12+D$2')
})

/** One material row with the quantity and percentage columns, as the workbooks lay them out. */
function pctWorkbook() {
  const sheet = `<worksheet><sheetData>
<row r="3">${s('A3', 'PACKAGE : BP04')}</row>
<row r="6">${s('A6', 'No')}${s('D6', 'Material Code ')}${s('E6', 'Description ')}${s('S6', 'Procurement ')}${s('X6', 'Total Quantity ')}${s('AF6', 'Percentage (%)')}</row>
<row r="7">${s('S7', 'Plan Place Order')}${s('T7', 'Actual Place Order')}${s('W7', 'Remarks')}${s('Y7', 'Total Quantity (By QS)')}${s('Z7', 'PO Quantity (By Purchase)')}${s('AB7', 'On site Quantity ')}${s('AF7', 'Not Yet PO')}${s('AG7', 'Placed Order')}${s('AH7', 'Production In Progress')}${s('AI7', 'Waiting For Shipment')}${s('AJ7', 'Shipping On The Way')}${s('AK7', 'Arrived WH & Site')}</row>
<row r="9"><c r="D9" t="inlineStr"><is><t>ST-01</t></is></c><c r="E9" t="inlineStr"><is><t>Stone</t></is></c><c r="Y9"><v>357</v></c><c r="Z9"><v>357</v></c><c r="AB9"><v>276</v></c><c r="AF9"><v>0</v></c><c r="AG9"><v>1</v></c><c r="AH9"><v>0</v></c><c r="AI9"><v>0</v></c><c r="AJ9"><v>0</v></c><c r="AK9"><v>0</v></c></row>
</sheetData></worksheet>`
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="ID Material" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  })
}

test('derived percentages are written into the workbook so it matches the Sheet', () => {
  const partial: MatItem = {
    ...item('a', 9, 'ST-01', 'Stone', {}),
    data: { cols: { code: 'ST-01', description: 'Stone' }, cells: { total: { v: 357 }, po: { v: 357 }, onsite: { v: 276 } } },
  }
  const res = exportToWorkbook(pctWorkbook(), 'bp04', [partial], {}, '2026-11-22', '2026-11-15')
  const xml = sheetOf(res.bytes)
  // Partly on site: Shipping On The Way is 1, production is 1, arrived is 276/357, and the rest waits.
  expect(xml).toContain('<c r="AH9"><v>1</v></c>')
  expect(xml).toContain(`<c r="AI9"><v>${1 - 276 / 357}</v></c>`)
  expect(xml).toContain('<c r="AJ9"><v>1</v></c>')
  expect(xml).toContain(`<c r="AK9"><v>${276 / 357}</v></c>`)
  // Placed Order already reads the derived value and is left alone; Not Yet PO is never written.
  expect(xml).toContain('<c r="AF9"><v>0</v></c>')
  expect(xml).toContain('<c r="AG9"><v>1</v></c>')
  expect(res.cells).toBe(4)

  // An omitted material keeps the workbook's own percentages: nothing to write.
  const omitted = { ...partial, edits: { mark: 'omit' as const } }
  expect(exportToWorkbook(pctWorkbook(), 'bp04', [omitted], {}, '2026-11-22', '2026-11-15').cells).toBe(0)
})

test('export leaves Not Yet PO value and formula untouched for an ordered material', () => {
  const sheet = `<worksheet><sheetData>
<row r="3">${s('A3', 'PACKAGE : BP04')}</row>
<row r="6">${s('A6', 'No')}${s('D6', 'Material Code ')}${s('E6', 'Description ')}${s('S6', 'Procurement ')}${s('X6', 'Total Quantity ')}${s('AF6', 'Percentage (%)')}</row>
<row r="7">${s('S7', 'Plan Place Order')}${s('T7', 'Actual Place Order')}${s('W7', 'Remarks')}${s('Y7', 'Total Quantity (By QS)')}${s('Z7', 'PO Quantity (By Purchase)')}${s('AB7', 'On site Quantity ')}${s('AF7', 'Not Yet PO')}${s('AG7', 'Placed Order')}${s('AH7', 'Production In Progress')}${s('AI7', 'Waiting For Shipment')}${s('AJ7', 'Shipping On The Way')}${s('AK7', 'Arrived WH & Site')}</row>
<row r="9"><c r="D9" t="inlineStr"><is><t>ST-01</t></is></c><c r="E9" t="inlineStr"><is><t>Stone</t></is></c><c r="Y9"><v>10</v></c><c r="Z9"><v>10</v></c><c r="AB9"><v>0</v></c><c r="AF9"><f>1-AG9</f><v>0.5</v></c><c r="AG9"><v>1</v></c><c r="AH9"><v>0</v></c><c r="AI9"><v>0</v></c><c r="AJ9"><v>0</v></c><c r="AK9"><v>0</v></c></row>
</sheetData></worksheet>`
  const book = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="ID Material" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  })
  const ordered: MatItem = {
    ...item('a', 9, 'ST-01', 'Stone', { poActual: '2026-11-20' }),
    data: {
      cols: { code: 'ST-01', description: 'Stone' },
      cells: { total: { v: 10 }, po: { v: 10 }, onsite: { v: 0 }, notYetPo: { f: 'oneMinusPlaced' }, placed: { v: 1 } },
    },
  }
  const res = exportToWorkbook(book, 'bp04', [ordered], {}, '2026-11-22', '2026-11-15')
  const xml = sheetOf(res.bytes)
  expect(xml).toContain('<c r="AF9"><f>1-AG9</f><v>0.5</v></c>')
  // Only T9 (Actual Place Order) and not Last Updated? Wait: there's no Last Updated col in this sheet, so only T9 changes.
  expect(res.cells).toBe(1)
})

test('single-batch material moved to Shipping then 50/100 onsite exports shipping 1, arrived 0.5, waiting 0.5', async () => {
  const { onsitePatch, procurementPatch } = await import('./stage')
  const base: MatItem = {
    ...item('a', 9, 'ST-01', 'Stone', {}),
    data: {
      cols: { code: 'ST-01', description: 'Stone', poActual: '2026-10-01' },
      cells: { total: { v: 100 }, po: { v: 100 }, onsite: { v: 0 } },
    },
  }
  const shipPatch = procurementPatch(base, 'shipping', '2026-11-20', true)
  const shipping: MatItem = { ...base, edits: { ...shipPatch } as MatItem['edits'] }
  const partialPatch = onsitePatch(shipping, 50, '2026-11-21')
  const partial: MatItem = { ...shipping, edits: { ...shipping.edits, ...partialPatch } as MatItem['edits'] }

  const res = exportToWorkbook(pctWorkbook(), 'bp04', [partial], {}, '2026-11-22', '2026-11-15')
  const xml = sheetOf(res.bytes)
  expect(xml).toContain('<c r="AH9"><v>1</v></c>')
  expect(xml).toContain('<c r="AI9"><v>0.5</v></c>')
  expect(xml).toContain('<c r="AJ9"><v>1</v></c>')
  expect(xml).toContain('<c r="AK9"><v>0.5</v></c>')
})

/** The Chamkarmon tracker's "Material Master": headers in rows 7 and 8, a section band in row 9, materials from row 10. */
function master(project = 'CHAMKARMON MIXED USE BUILDING') {
  const sheet = `<worksheet><sheetData>
<row r="1">${s('A1', `PROJECT NAME : ${project}`)}</row>
<row r="7">${s('A7', 'No')}${s('B7', 'Material Code')}${s('C7', 'Description')}${s('D7', 'Size')}${s('I7', 'Supplier / Source')}${s('J7', 'Material Submission (Technical)')}${s('N7', 'Sample Submission')}${s('R7', 'Procurement')}${s('W7', 'Quantity')}${s('AC7', 'Remarks')}${s('AD7', 'Last Updated')}</row>
<row r="8">${s('J8', 'Plan Submit')}${s('K8', 'Actual Submit')}${s('L8', 'Approved Date')}${s('M8', 'Status')}${s('N8', 'Plan Submit')}${s('O8', 'Actual Submit')}${s('P8', 'Approved Date')}${s('Q8', 'Status')}${s('R8', 'Plan PO')}${s('S8', 'Actual PO')}${s('T8', 'Plan Arrive Site')}${s('U8', 'Actual Arrive Site')}${s('V8', 'Procurement Status')}${s('W8', 'Unit')}${s('X8', 'Total Qty (from Material by Floor)')}${s('Y8', 'PO Qty')}${s('Z8', 'On-site Qty')}${s('AA8', 'Remaining Qty')}</row>
<row r="9">${s('A9', 'FLOOR FINISHING')}</row>
<row r="10">${s('A10', '6')}${s('B10', 'FL-01')}${s('C10', 'Vinyl Flooring')}${s('M10', 'Not Yet Submit')}${s('Q10', 'Not Yet Submit')}${s('V10', 'Not Yet PO')}${s('W10', 'm2')}<c r="X10"><f>SUM(1,2)</f><v>3</v></c></row>
<row r="11">${s('A11', '7')}${s('B11', 'FT-01')}${s('C11', 'Floor Termination Stainless Steel')}${s('V11', 'Not Yet PO')}</row>
</sheetData><mergeCells count="5"><mergeCell ref="A7:A8"/><mergeCell ref="J7:M7"/><mergeCell ref="N7:Q7"/><mergeCell ref="R7:V7"/><mergeCell ref="W7:AA7"/></mergeCells></worksheet>`
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Read Me" sheetId="1" r:id="rId1"/><sheet name="Material Master" sheetId="3" r:id="rId2"/></sheets><calcPr calcId="1"/></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData/></worksheet>'),
    'xl/worksheets/sheet2.xml': strToU8(sheet),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs count="2"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>'),
  })
}

test('Chamkarmon writes into the Material Master sheet of its tracker', () => {
  const fl = { ...item('fl', 10, 'FL-01', 'Vinyl Flooring', { description: 'SPC Flooring', msActual: '2026-12-10', msStatus: 'Approved', ssActual: '2026-12-10', ssApproved: '2026-12-10', total: 55.4, poActual: '2026-12-15', po: 55.4 }), package: 'chamkarmon' }
  const res = exportToWorkbook(master(), 'chamkarmon', [fl, { ...item('ft', 11, 'FT-01', 'Floor Termination Stainless Steel', {}), package: 'chamkarmon' }], { 'fl:purchase:2026-12-13': 'PO sent to Regent' }, '2026-12-13', '2026-12-06')
  const xml = strFromU8(unzipSync(res.bytes)['xl/worksheets/sheet2.xml']!)
  expect(xml).toContain('<t xml:space="preserve">SPC Flooring</t>') // C10 description
  expect(xml).toContain(`<c r="K10" s="2"><v>${excelSerial('2026-12-10')}</v></c>`)
  expect(xml).toMatch(/<c r="M10"[^>]*><is><t xml:space="preserve">Approved<\/t>/)
  expect(xml).toMatch(/<c r="Q10"[^>]*><is><t xml:space="preserve">Approved<\/t>/) // sample status follows the sample dates
  expect(xml).toMatch(/<c r="V10"[^>]*><is><t xml:space="preserve">Placed Order<\/t>/) // procurement status in the workbook's words
  expect(xml).toContain(`<c r="S10" s="2"><v>${excelSerial('2026-12-15')}</v></c>`)
  expect(xml).toContain('<c r="X10"><v>55.4</v></c>')
  expect(xml).toContain('<c r="Y10"><v>55.4</v></c>')
  expect(xml).toContain('<t xml:space="preserve">PO sent to Regent</t>') // AC Remarks
  expect(xml).toContain(`<c r="AD10" s="2"><v>${excelSerial('2026-11-25')}</v></c>`)
  expect(xml).toContain('<c r="V11" s="1" t="inlineStr"><is><t>Not Yet PO</t></is></c>') // an untouched material stays as it was
  expect(res).toMatchObject({ materials: 1, notFound: [] })
  // Clearing both sample dates takes the sample status back to Not Yet Submit instead of leaving Approved in the workbook.
  const cleared = { ...item('fl', 10, 'FL-01', 'Vinyl Flooring', { ssActual: '', ssApproved: '' }), package: 'chamkarmon' }
  cleared.data.cols = { ...cleared.data.cols, ssActual: '2026-12-01', ssApproved: '2026-12-05' }
  const files = unzipSync(master())
  const approved = strFromU8(files['xl/worksheets/sheet2.xml']!).replace(/(<c r="Q10"[^>]*><is><t>)Not Yet Submit/, '$1Approved')
  expect(approved).toContain('<t>Approved</t>')
  const book = zipSync({ ...files, 'xl/worksheets/sheet2.xml': strToU8(approved) })
  const back = strFromU8(unzipSync(exportToWorkbook(book, 'chamkarmon', [cleared], {}, '2026-12-13', '2026-12-06').bytes)['xl/worksheets/sheet2.xml']!)
  expect(back).toMatch(/<c r="Q10"[^>]*><is><t[^>]*>Not Yet Submit<\/t>/)
  expect(() => exportToWorkbook(master('SOMEWHERE ELSE'), 'chamkarmon', [], {}, '2026-12-13', '2026-12-06')).toThrow('not the Chamkarmon')
  expect(() => exportToWorkbook(workbook(), 'chamkarmon', [], {}, '2026-12-13', '2026-12-06')).toThrow('no "Material Master" sheet')
})

test('manual percentage overrides export as typed, and status moves overwrite them in the exported workbook', async () => {
  const { procurementPatch } = await import('./stage')
  const base: MatItem = {
    ...item('a', 9, 'ST-01', 'Stone', {}),
    data: {
      cols: { code: 'ST-01', description: 'Stone', poActual: '2026-10-01' },
      cells: { total: { v: 357 }, po: { v: 357 }, onsite: { v: 276 } },
    },
    edits: { placed: 0.75, arrived: 0.6 },
  }
  const manualXml = sheetOf(exportToWorkbook(pctWorkbook(), 'bp04', [base], {}, '2026-11-22', '2026-11-15').bytes)
  expect(manualXml).toContain('<c r="AG9"><v>0.75</v></c>')
  expect(manualXml).toContain('<c r="AK9"><v>0.6</v></c>')

  const patch = procurementPatch(base, 'onsite', '2026-11-22', true)
  const movedEdits = Object.fromEntries(Object.entries({ ...base.edits, ...patch }).filter(([, v]) => v !== null)) as MatItem['edits']
  const moved: MatItem = { ...base, edits: movedEdits }
  const movedXml = sheetOf(exportToWorkbook(pctWorkbook(), 'bp04', [moved], {}, '2026-11-22', '2026-11-15').bytes)
  expect(movedXml).toContain('<c r="AG9"><v>1</v></c>')
  expect(movedXml).toContain('<c r="AH9"><v>1</v></c>')
  expect(movedXml).toContain('<c r="AJ9"><v>1</v></c>')
  expect(movedXml).toContain('<c r="AK9"><v>1</v></c>')
})

const letter = (n: number) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }
const textsOf = (xml: string) => {
  const out = new Map<string, string>()
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\br="([A-Z]+\d+)"/.exec(m[1]!)?.[1]
    if (ref) out.set(ref, m[2] ? runText(m[2]) : '')
  }
  return out
}

test('the newest PM note across all weeks is written, even when only a three-week-old note exists', () => {
  const notes = {
    'a:pm:2026-10-25': 'Three weeks ago',
    'a:pm:2026-11-22': 'Older PM note',
    'a:pm:2026-11-15': '', // an empty note in a newer week does not hide the latest body
    'a:purchase:2026-11-15': 'Purchase from last week',
    'a:purchase:2026-11-22': 'Purchase newest',
  }
  const xml = sheetOf(exportToWorkbook(workbook(), 'bp04', [item('a', 9, 'ST-01', 'Stone', {})], notes, '2026-11-29', '2026-11-22').bytes)
  expect(xml).toContain('<t xml:space="preserve">Older PM note</t>')
  expect(xml).not.toContain('Three weeks ago')
  expect(xml).toContain('<t xml:space="preserve">Purchase newest</t>')
  expect(xml).not.toContain('Purchase from last week')

  const older = exportToWorkbook(workbook(), 'bp04', [item('a', 9, 'ST-01', 'Stone', {})], { 'a:pm:2026-10-25': 'Three weeks ago' }, '2026-11-29', '2026-11-22')
  expect(sheetOf(older.bytes)).toContain('<t xml:space="preserve">Three weeks ago</t>')
})

test('a Material Master without a PM column gains one with the note, and findColumns maps it on re-import', () => {
  const fl = { ...item('fl', 10, 'FL-01', 'Vinyl Flooring', {}), package: 'chamkarmon' as const }
  const res = exportToWorkbook(master(), 'chamkarmon', [fl], { 'fl:pm:2026-12-13': 'Awaiting PM approval' }, '2026-12-13', '2026-12-06')
  const files = unzipSync(res.bytes)
  const xml = strFromU8(files['xl/worksheets/sheet2.xml']!)
  expect(xml).toContain('<c r="AE7" s="1" t="inlineStr"><is><t xml:space="preserve">PM Team Remarks</t></is></c>')
  expect(xml).toContain('<t xml:space="preserve">Awaiting PM approval</t>')
  expect(xml).toContain('<mergeCell ref="AE7:AE8"/>')
  expect(xml).toContain('<col min="31" max="31" width="40" customWidth="1"/>')
  const texts = textsOf(xml)
  const merges = [...xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map((m) => ({ c1: columnNumber(m[1]!), r1: Number(m[2]), c2: columnNumber(m[3]!), r2: Number(m[4]) }))
  const cols = findColumns((col, row) => texts.get(`${letter(col)}${row}`) ?? '', 40, merges, 'Chamkarmon Material Master', 7)
  expect(cols.get('pmRemarks')).toBe('AE')
  expect(texts.get('AE10')).toBe('Awaiting PM approval')
  expect(cols.get('procRemarks')).toBe('AC')
})

function insertBook() {
  const sheet = `<worksheet><dimension ref="A1:AI25"/><sheetData>
<row r="1">${s('A1', 'PROJECT NAME : CHAMKARMON MIXED USE BUILDING')}</row>
<row r="7">${s('A7', 'No')}${s('B7', 'Material Code')}${s('C7', 'Description')}${s('D7', 'Size')}${s('I7', 'Supplier / Source')}${s('J7', 'Material Submission (Technical)')}${s('N7', 'Sample Submission')}${s('R7', 'Procurement')}${s('W7', 'Quantity')}${s('AB7', 'Percentage (%)')}${s('AH7', 'Remarks')}${s('AI7', 'Last Updated')}</row>
<row r="8">${s('J8', 'Plan Submit')}${s('K8', 'Actual Submit')}${s('L8', 'Approved Date')}${s('M8', 'Status')}${s('N8', 'Plan Submit')}${s('O8', 'Actual Submit')}${s('P8', 'Approved Date')}${s('Q8', 'Status')}${s('R8', 'Plan PO')}${s('S8', 'Actual PO')}${s('T8', 'Plan Arrive Site')}${s('U8', 'Actual Arrive Site')}${s('V8', 'Procurement Status')}${s('W8', 'Unit')}${s('X8', 'Total Qty (from Material by Floor)')}${s('Y8', 'PO Qty')}${s('Z8', 'On-site Qty')}${s('AA8', 'Remaining Qty')}${s('AB8', 'Not Yet PO')}${s('AC8', 'Placed Order')}${s('AD8', 'Production In Progress')}${s('AE8', 'Waiting For Shipment')}${s('AF8', 'Shipping On The Way')}${s('AG8', 'Arrived WH & Site')}</row>
<row r="9">${s('A9', 'FLOOR FINISHING')}</row>
<row r="10">${s('A10', '6')}${s('B10', 'FL-01')}${s('C10', 'Vinyl Flooring')}${s('D10', '3mm')}${s('W10', 'm2')}<c r="X10"><v>10</v></c><c r="Y10"><v>10</v></c><c r="Z10"><v>0</v></c><c r="AA10"><f>X10-Z10</f><v>10</v></c><c r="AB10"><f>1-AC10</f></c><c r="AC10"><v>0</v></c></row>
<row r="11">${s('A11', '7')}${s('B11', 'FT-01')}${s('C11', 'Floor Termination')}${s('W11', 'm2')}<c r="X11"><v>5</v></c><c r="Y11"><v>5</v></c><c r="Z11"><v>0</v></c><c r="AA11"><f>X11-Z11</f><v>5</v></c><c r="AB11"><f>1-AC11</f></c><c r="AC11"><v>0</v></c></row>
<row r="25">${s('A25', 'TOTAL')}<c r="X25"><f>SUM(Y10:Y20)</f></c></row>
</sheetData><mergeCells count="7"><mergeCell ref="A7:A8"/><mergeCell ref="J7:M7"/><mergeCell ref="N7:Q7"/><mergeCell ref="R7:V7"/><mergeCell ref="W7:AA7"/><mergeCell ref="AB7:AG7"/><mergeCell ref="B12:B13"/></mergeCells></worksheet>`
  const summary = `<worksheet><sheetData><row r="1"><c r="A1"><f>'Material Master'!Y15</f></c></row></sheetData></worksheet>`
  const drawing = '<xdr:wsDr xmlns:xdr="x"><xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:row>14</xdr:row></xdr:from><xdr:to><xdr:col>6</xdr:col><xdr:row>14</xdr:row></xdr:to></xdr:twoCellAnchor></xdr:wsDr>'
  return zipSync({
    '[Content_Types].xml': strToU8('<Types><Override PartName="/xl/calcChain.xml" ContentType="x"/></Types>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Read Me" sheetId="1" r:id="rId1"/><sheet name="Material Master" sheetId="2" r:id="rId2"/><sheet name="Summary" sheetId="3" r:id="rId3"/></sheets><definedNames><definedName name="Print_Area">\'Material Master\'!$A$1:$AI$25</definedName></definedNames><calcPr calcId="1"/></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/><Relationship Id="rId9" Target="calcChain.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData/></worksheet>'),
    'xl/worksheets/sheet2.xml': strToU8(sheet),
    'xl/worksheets/sheet3.xml': strToU8(summary),
    'xl/worksheets/_rels/sheet2.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'),
    'xl/drawings/drawing1.xml': strToU8(drawing),
    'xl/calcChain.xml': strToU8('<calcChain><c r="X25"/></calcChain>'),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs count="2"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>'),
  })
}

test('an app-added material gets a new row, shifts formulas/merges/drawings, and is not duplicated on re-export', () => {
  const pct = { placed: { v: 1 }, production: { v: 0 }, waiting: { v: 0 }, shipping: { v: 0 }, arrived: { v: 0 } }
  const fl: MatItem = {
    ...item('fl', 10, 'FL-01', 'Vinyl Flooring', {}), package: 'chamkarmon',
    data: { cols: { code: 'FL-01', description: 'Vinyl Flooring' }, cells: { total: { v: 10 }, po: { v: 10 }, onsite: { v: 0 }, ...pct } },
  }
  const ft: MatItem = {
    ...item('ft', 12, 'FT-01', 'Floor Termination', {}), package: 'chamkarmon',
    data: { cols: { code: 'FT-01', description: 'Floor Termination' }, cells: { total: { v: 5 }, po: { v: 5 }, onsite: { v: 0 }, ...pct } },
  }
  const added: MatItem = {
    id: 'chamkarmon-id-app-1', package: 'chamkarmon', sheet: 'id', pos: 11, kind: 'item',
    data: {
      cols: { code: 'NW-01', description: 'New Stone', spec: '20mm', brand: 'Acme', pic: 'Sokha', unit: 'm2', msStatus: 'Not Yet Submit' },
      cells: {
        total: { v: 12 }, po: { v: 12 }, shd: { v: 0 }, onsite: { v: 0 }, remaining: { f: 'totalMinusOnsite' },
        placed: { v: 1 }, production: { v: 0 }, waiting: { v: 0 }, shipping: { v: 0 }, arrived: { v: 0 }, notYetPo: { f: 'notYetPo' },
      },
    },
    edits: {}, updatedAt: '2026-12-13T03:00:00Z',
  }
  const items = [fl, added, ft]
  const res = exportToWorkbook(insertBook(), 'chamkarmon', items, {}, '2026-12-13', '2026-12-06')
  expect(res).toMatchObject({ added: 1, materials: 1, notFound: [] })
  const files = unzipSync(res.bytes)
  const xml = strFromU8(files['xl/worksheets/sheet2.xml']!)
  const row = (n: number) => new RegExp(`<row r="${n}"[\\s\\S]*?<\\/row>`).exec(xml)?.[0] ?? ''
  const row11 = row(11), row12 = row(12), row26 = row(26)
  expect(row(10)).toContain('FL-01')
  expect(row11).toContain('NW-01')
  expect(row(11)).toContain('New Stone')
  expect(row12).toContain('FT-01') // pushed down
  expect(row11).toContain('20mm')
  expect(row11).toContain('m2')
  expect(row11).toContain('<c r="X11"><v>12</v></c>')
  expect(row11).toContain('<c r="Y11"><v>12</v></c>')
  // Template formulas are copied to their own row; the kept remaining formula is not overwritten.
  expect(row11).toContain('<c r="AA11"><f>X11-Z11</f></c>')
  expect(row11).toContain('<c r="AB11"><f>1-AC11</f></c>')
  expect(row11).toContain('<c r="AC11"><v>1</v></c>')
  // A formula below grows a range that spans the insert point; another sheet's reference moves too.
  expect(row26).toContain('<f>SUM(Y10:Y21)</f>')
  expect(strFromU8(files['xl/worksheets/sheet3.xml']!)).toContain("'Material Master'!Y16")
  expect(xml).toContain('<mergeCell ref="B13:B14"/>')
  expect(xml).toContain('<dimension ref="A1:AI26"/>')
  expect(strFromU8(files['xl/drawings/drawing1.xml']!)).toContain('<xdr:row>15</xdr:row>')
  expect(files['xl/calcChain.xml']).toBeUndefined()
  expect(strFromU8(files['xl/workbook.xml']!)).toContain("'Material Master'!$A$1:$AI$26")

  // Exporting the same items again finds the inserted row by code+description and adds nothing.
  const again = exportToWorkbook(res.bytes, 'chamkarmon', items, {}, '2026-12-13', '2026-12-06')
  expect(again).toMatchObject({ added: 0, cells: 0 })
  // A later edit updates that row without inserting a duplicate.
  const edited = items.map((i) => i.id === added.id ? { ...i, edits: { spec: '25mm' } } : i)
  const editedFiles = unzipSync(exportToWorkbook(res.bytes, 'chamkarmon', edited, {}, '2026-12-13', '2026-12-06').bytes)
  const editedXml = strFromU8(editedFiles['xl/worksheets/sheet2.xml']!)
  expect((editedXml.match(/NW-01/g) ?? []).length).toBe(1)
  expect(editedXml).toContain('<t xml:space="preserve">25mm</t>')
})

test('consecutive app-added materials keep app order and the first lands under a new section row', () => {
  const fl: MatItem = { ...item('fl', 10, 'FL-01', 'Vinyl Flooring', {}), package: 'chamkarmon' }
  const ft: MatItem = { ...item('ft', 11, 'FT-01', 'Floor Termination Stainless Steel', {}), package: 'chamkarmon' }
  const section: MatItem = {
    id: 'bp04-id-sec-1', package: 'chamkarmon', sheet: 'id', pos: 12, kind: 'section',
    data: { cols: { no: '8', description: 'PAINTING' }, cells: {}, level: 0, end: 14 }, edits: {}, updatedAt: '2026-12-13T03:00:00Z',
  }
  const a: MatItem = {
    id: 'bp04-id-app-1', package: 'chamkarmon', sheet: 'id', pos: 13, kind: 'item',
    data: { cols: { code: 'PT-01', description: 'Paint A' }, cells: { total: { v: 5 } } }, edits: {}, updatedAt: '2026-12-13T03:00:00Z',
  }
  const b: MatItem = {
    id: 'bp04-id-app-2', package: 'chamkarmon', sheet: 'id', pos: 14, kind: 'item',
    data: { cols: { code: 'PT-02', description: 'Paint B' }, cells: { total: { v: 7 } } }, edits: {}, updatedAt: '2026-12-13T03:00:00Z',
  }
  const res = exportToWorkbook(master(), 'chamkarmon', [fl, ft, section, a, b], {}, '2026-12-13', '2026-12-06')
  expect(res).toMatchObject({ added: 2, notFound: [] })
  const xml = strFromU8(unzipSync(res.bytes)['xl/worksheets/sheet2.xml']!)
  const rowOf = (code: string) => {
    const m = new RegExp(`<row r="(\\d+)"[^>]*>(?:(?!<\\/row>)[\\s\\S])*${code}`).exec(xml)
    return m ? Number(m[1]) : null
  }
  expect(rowOf('FT-01')).toBe(11)
  expect(rowOf('PAINTING')).toBe(12)
  expect(rowOf('PT-01')).toBe(13)
  expect(rowOf('PT-02')).toBe(14)
  expect(xml).toMatch(/<c r="A12"[^>]*>[\s\S]*?<t xml:space="preserve">8<\/t>/)
  expect(xml).toMatch(/<c r="C12"[^>]*>[\s\S]*?<t xml:space="preserve">PAINTING<\/t>/)
  // The section row takes its look from the section band above it (row 9's style).
  expect(xml).toMatch(/<c r="A12" s="1"[^>]*>[\s\S]*?<t xml:space="preserve">8<\/t>/)
})

test('inserted rows move rules, validations, links, filters, breaks, comments, VML and tables', () => {
  const files = unzipSync(insertBook())
  const xml = strFromU8(files['xl/worksheets/sheet2.xml']!)
    .replace('<mergeCells', '<conditionalFormatting sqref="X10:X25"><cfRule type="expression" priority="1"><formula>X11&gt;0</formula></cfRule></conditionalFormatting>'
      + '<dataValidation type="list" sqref="D10 D12:D25"><formula1>$A$12:$A$25</formula1></dataValidation>'
      + '<hyperlink ref="B12" r:id="rId5"/><autoFilter ref="A9:AI25"/>'
      + '<rowBreaks count="1" manualBreakCount="1"><brk id="25" max="16383" man="1"/></rowBreaks><mergeCells')
  files['xl/worksheets/sheet2.xml'] = strToU8(xml)
  files['xl/worksheets/_rels/sheet2.xml.rels'] = strToU8(strFromU8(files['xl/worksheets/_rels/sheet2.xml.rels']!)
    .replace('</Relationships>', '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>'
      + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>'))
  files['xl/comments1.xml'] = strToU8('<comments><commentList><comment ref="A12" authorId="0"><text><t>Note</t></text></comment></commentList></comments>')
  files['xl/drawings/vmlDrawing1.vml'] = strToU8('<xml xmlns:x="x"><x:Row>12</x:Row><x:Anchor>1, 0, 12, 0, 2, 0, 13, 0</x:Anchor></xml>')
  files['xl/tables/table1.xml'] = strToU8('<table id="1" name="T" displayName="T" ref="A9:AI25" totalsRowShown="0"><autoFilter ref="A9:AI25"/></table>')
  const fl: MatItem = { ...item('fl', 10, 'FL-01', 'Vinyl Flooring', {}), package: 'chamkarmon' }
  const added: MatItem = {
    id: 'chamkarmon-id-app-2', package: 'chamkarmon', sheet: 'id', pos: 11, kind: 'item',
    data: { cols: { code: 'NW-02', description: 'Extra' }, cells: { total: { v: 1 } } }, edits: {}, updatedAt: '2026-12-13T03:00:00Z',
  }
  const out = unzipSync(exportToWorkbook(zipSync(files), 'chamkarmon', [fl, added], {}, '2026-12-13', '2026-12-06').bytes)
  const sheet = strFromU8(out['xl/worksheets/sheet2.xml']!)
  expect(sheet).toContain('<conditionalFormatting sqref="X10:X26"><cfRule type="expression" priority="1"><formula>X12&gt;0</formula></cfRule></conditionalFormatting>')
  expect(sheet).toContain('<dataValidation type="list" sqref="D10 D13:D26"><formula1>$A$13:$A$26</formula1></dataValidation>')
  expect(sheet).toContain('<hyperlink ref="B13" r:id="rId5"/>')
  expect(sheet).toContain('<autoFilter ref="A9:AI26"/>')
  expect(sheet).toContain('<brk id="26" max="16383" man="1"/>')
  expect(strFromU8(out['xl/comments1.xml']!)).toContain('<comment ref="A13" authorId="0">')
  const vml = strFromU8(out['xl/drawings/vmlDrawing1.vml']!)
  expect(vml).toContain('<x:Row>13</x:Row>')
  expect(vml).toContain('<x:Anchor>1, 0, 13, 0, 2, 0, 14, 0</x:Anchor>')
  const table = strFromU8(out['xl/tables/table1.xml']!)
  expect(table).toContain('ref="A9:AI26"')
  expect(table).toContain('<autoFilter ref="A9:AI26"/>')
})
