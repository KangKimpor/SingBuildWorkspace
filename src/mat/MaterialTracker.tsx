import './mat.css'
import './mat-items.css'
import '@/styles/apple-controls.css'
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import { ChevronsDown, ChevronsUp, FileDown, Maximize2, Minimize2, Plus, Search, X } from '@/components/icons'
import { ChangedChip } from '@/components/ChangedChip'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { NotFound } from '@/components/NotFound'
import { usePhone } from '@/shell/usePhone'
import { cachedAccess, fetchAccess } from './api'
import type { MatResetItemWeekResult, NewMatItemInput, NewMatSectionInput } from './api'
import { canonicalOwners, ownerKey, ownerList } from './owners'
import { AddMaterialDialog } from './AddMaterialDialog'
import { changedCells } from './changes'
import { codeOf, effectiveCol, effectiveMark, formatCol } from './formulas'
import { HandlerSelect } from './HandlerSelect'
import type { OnCell, OnFields, OnRemark } from './MatCells'
import { MatItems } from './MatItems'
import { MatLoading } from './MatLoading'
import { MatSourcePanel } from './MatSourcePanel'
import { MatSyncBanner } from './MatSyncBanner'
import { WorkbookExportDialog } from './WorkbookExportDialog'
import type { ExportNote } from './WorkbookExportDialog'
import type { MatPicture } from './MatSourcePanel'
import { COLUMN_VIEWS, MatPictureDialog, MatTable } from './MatTable'
import type { ColumnView } from './MatTable'
import { useMat } from './store'
import type { MatState, SaveStatus } from './store'
import { clearPctOverridesOnStatusChange, pctEditValue, sectionTree } from './stage'
import type { PctCell } from './stage'
import { MARK_LABELS, PCT_CELLS, sheetLabel, workbookPackage } from './types'
import type { MatItem, MatLog, Pkg, Sheet } from './types'

const PhoneMaterials = lazy(() => import('./PhoneMaterials'))

type Tab = Extract<Sheet, 'id' | 'mep'>
type Mark = NonNullable<MatItem['data']['mark']>

type View = 'list' | 'board' | 'sheet'
/** List and Board are item-centric (D-57); Sheet is the workbook layout for bulk typing. */
const VIEWS: { id: View; label: string }[] = [{ id: 'list', label: 'List' }, { id: 'board', label: 'Board' }, { id: 'sheet', label: 'Sheet' }]
/** The two material sheets, as the package's workbook names them. The workbook's note sheets are not shown. The BP02 workbook
 * and Chamkarmon's tracker (one "Material Master" sheet) have no MEP sheet. */
const sheetsOf = (pkg: Pkg): { id: Tab; label: string }[] =>
  (pkg === 'bp02' || pkg === 'chamkarmon' ? ['id'] as const : ['id', 'mep'] as const).map((id) => ({ id, label: sheetLabel(pkg, id) }))
/** MEP rows carry no Person In Charge: the workbook hides the column and the tracker leaves it out. */
const MEP_OMIT: ReadonlySet<string> = new Set(['pic'])
/** The workbook legend (W1:W3): green, beige and yellow rows. */
const MARKS: Record<Mark, string> = MARK_LABELS


/** A project's Material List tab: signed-in staff. Anyone else sees the ordinary Not found page. */
export default function MaterialTracker({ pkg, actionsSlot }: { pkg: Pkg; actionsSlot?: HTMLElement | null }) {
  const phone = usePhone()
  const [access, setAccess] = useState<boolean | null>(() => cachedAccess())
  useEffect(() => {
    if (access !== null) return
    let live = true
    fetchAccess().then((ok) => { if (live) setAccess(ok) }, () => { if (live) setAccess(false) })
    return () => { live = false }
  }, [access])
  if (access === null) return <MatLoading compact={phone}/>
  if (!access) return <NotFound/>
  if (phone) return <Suspense fallback={<MatLoading compact/>}><PhoneMaterials pkg={pkg}/></Suspense>
  return <MaterialList pkg={pkg} actionsSlot={actionsSlot}/>
}

/** Shows failed saves and offline-queued saves; normal saving and saved stay quiet. */
function SaveState({ status }: { status: SaveStatus }) {
  if (status === 'error') {
    return <span className="pill mat-save" data-tone="error" role="status">
      <span className="dot" aria-hidden="true"/>Could not save
    </span>
  }
  if (status === 'offline') {
    return <span className="pill mat-save" data-tone="warn" role="status">
      <span className="dot" aria-hidden="true"/>Saved offline
    </span>
  }
  return null
}

function MaterialList({ pkg, actionsSlot }: { pkg: Pkg; actionsSlot?: HTMLElement | null }) {
  const [params, setParams] = useSearchParams()
  const sheets = sheetsOf(pkg)
  const tab = sheets.find((t) => t.id === params.get('s'))?.id ?? 'id'
  const view = VIEWS.find((v) => v.id === params.get('v'))?.id ?? 'list'
  // Defer heavy sheet/view tree swaps so the pressed tab highlights immediately without blocking click feedback (D-94).
  const deferredTab = useDeferredValue(tab)
  const deferredView = useDeferredValue(view)
  const setView = (next: View) => setParams((prev) => { prev.set('v', next); return prev })
  const [expanded, setExpanded] = useState(false)
  const [exportNote, setExportNote] = useState<ExportNote | null>(null)
  const {
    state, error, saveStatus, online, pendingCount, queueError,
    refresh, retryPending, discardPending,
    setCell, setFields, setRemark, revertLog, resetItemWeek, addItem, addSection, remove,
  } = useMat(pkg)
  const go = (nextTab: Tab) => setParams((prev) => { prev.set('s', nextTab); return prev })
  const toggleExpand = useCallback(() => setExpanded((e) => !e), [])

  useEffect(() => {
    document.documentElement.setAttribute('data-mat', '')
    return () => {
      document.documentElement.removeAttribute('data-mat')
      document.documentElement.removeAttribute('data-mat-expanded')
    }
  }, [])
  useEffect(() => {
    document.documentElement.toggleAttribute('data-mat-expanded', expanded)
    if (!expanded) return
    // Escape leaves full screen, unless an editor, a field, the detail panel or a dialog took the key first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select')) return
      if (document.querySelector('[role="dialog"], .mi-panel')) return
      setExpanded(false)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [expanded])

  let body
  if (!state) {
    body = error
      ? <p className="mat-error" role="alert">Could not load the material list. {error}{' '}
        <button type="button" className="text-link" onClick={() => void refresh()}>Try again</button></p>
      : <MatLoading/>
  } else if (deferredView !== 'sheet') {
    body = <ItemsView key={`${pkg}:${deferredTab}`} sheet={deferredTab} state={state} view={deferredView}
      expanded={expanded} onToggleExpand={toggleExpand} onFields={setFields} onRemark={setRemark}
      onRevertLog={revertLog} onResetItemWeek={resetItemWeek} onAddItem={addItem} onAddSection={addSection} onDelete={remove}/>
  } else {
    body = <SheetView key={`${pkg}:${deferredTab}`} sheet={deferredTab} state={state}
      caption={`${pkg === 'chamkarmon' ? 'Chamkarmon' : pkg.toUpperCase()} ${sheetLabel(pkg, deferredTab)}`}
      expanded={expanded} onToggleExpand={toggleExpand}
      onCell={setCell} onFields={setFields} onRemark={setRemark} onAddItem={addItem} onAddSection={addSection}/>
  }

  const sheetNav = <nav className="mat-tabs" aria-label="Material list">
    <div className="view-tabs" role="group" aria-label="Sheet">
      {sheets.map((t) => <button key={t.id} type="button" className="view-tab" aria-current={t.id === tab ? 'page' : undefined} onClick={() => go(t.id)}>{t.label}</button>)}
    </div>
  </nav>
  const viewTabs = <div className="view-tabs mat-view-tabs" role="group" aria-label="View">
    {VIEWS.map((v) => <button key={v.id} type="button" className="view-tab" aria-pressed={v.id === view} onClick={() => setView(v.id)}>{v.label}</button>)}
  </div>
  const exportButton = state && workbookPackage(pkg) ? <WorkbookExport pkg={pkg} state={state} onDone={setExportNote}/> : null
  // Inside the project frame these page-level actions live in the shared header (where Export to workbook sits on the
  // other views); rendered on their own (tests, standalone) they keep a compact heading row.
  const heading = actionsSlot !== undefined
    ? (actionsSlot ? createPortal(<>
        <h2 className="sr-only">Material list</h2>
        <SaveState status={saveStatus}/>
        {sheetNav}
        {viewTabs}
        {exportButton}
      </>, actionsSlot) : null)
    : <header className="mat-heading">
        <h2 className="sr-only">Material list</h2>
        {sheetNav}
        <SaveState status={saveStatus}/>
        <div className="heading-actions">
          {viewTabs}
          {exportButton}
        </div>
      </header>

  return <div className="mat-page" data-view={deferredView} data-expanded={expanded || undefined}>
    {heading}
    {exportNote && <div className="mat-export-note" role="status" data-tone={exportNote.tone}>
      <span>{exportNote.text}</span>
      {exportNote.detail && <details><summary>Show which</summary><ul>{exportNote.detail.map((d) => <li key={d}>{d}</li>)}</ul></details>}
      <button type="button" className="ibtn" aria-label="Dismiss" onClick={() => setExportNote(null)}><X size={14} aria-hidden="true"/></button>
    </div>}
    <MatSyncBanner
      online={online}
      pendingCount={pendingCount}
      saveStatus={saveStatus}
      queueError={queueError}
      onRetry={retryPending}
      onDiscard={discardPending}
    />
    {state && error && <p className="mat-error" role="alert">Could not refresh. {error}</p>}
    {body}
  </div>
}

/** Opens the export sheet (D-60, D-135); the result shows in the note under the heading. */
function WorkbookExport({ pkg, state, onDone }: { pkg: Pkg; state: MatState; onDone: (note: ExportNote | null) => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="btn-secondary nbc-page-action mat-export" aria-haspopup="dialog" onClick={() => { onDone(null); setOpen(true) }}>
      <FileDown size={14} aria-hidden="true"/>Export to workbook
    </button>
    {open && <WorkbookExportDialog pkg={pkg} state={state} onDone={onDone} onClose={() => setOpen(false)}/>}
  </>
}

const EMPTY_PICS: string[] = []

/** List and Board. Details and photos are edited in the material's own panel (D-144); the picture viewer only shows a photo. */
function ItemsView({ sheet, state, view, expanded, onToggleExpand, onFields, onRemark, onRevertLog, onResetItemWeek, onAddItem, onAddSection, onDelete }: {
  sheet: Tab; state: MatState; view: 'list' | 'board'; expanded: boolean; onToggleExpand: () => void
  onFields: OnFields; onRemark: OnRemark
  onRevertLog: (entry: MatLog) => Promise<void>
  onResetItemWeek: (id: string) => Promise<MatResetItemWeekResult>
  onAddItem: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
  onAddSection: (input: Omit<NewMatSectionInput, 'package'>) => Promise<MatItem>
  onDelete: (id: string) => Promise<void>
}) {
  const [picture, setPicture] = useState<MatPicture | null>(null)
  return <>
    <MatItems sheet={sheet} state={state} view={view} expanded={expanded} onToggleExpand={onToggleExpand}
      onFields={onFields} onRemark={onRemark} onRevertLog={onRevertLog} onResetItemWeek={onResetItemWeek} onAddItem={onAddItem} onAddSection={onAddSection} onDelete={onDelete}
      onPicture={setPicture}/>
    <MatPictureDialog picture={picture} onClose={() => setPicture(null)}/>
  </>
}

const COUNT = new Intl.NumberFormat('en-US')
const PCT_CELL_SET: ReadonlySet<string> = new Set(PCT_CELLS)
const text = (item: MatItem, key: 'pic' | 'msStatus') => formatCol(effectiveCol(item, key)).trim()
const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b))
/** One entry per person however their name was typed (D-104). */
const people = (values: string[]) => ownerList(canonicalOwners(values))
/** What the search box looks through: code, description, brand, specification and location. */
const SEARCH_COLS = ['description', 'brand', 'spec', 'location'] as const
const searchCache = new WeakMap<MatItem, string>()
function searchText(item: MatItem) {
  let hay = searchCache.get(item)
  if (hay === undefined) {
    hay = [codeOf(item), ...SEARCH_COLS.map((k) => formatCol(effectiveCol(item, k)))].join(' ').toLowerCase()
    searchCache.set(item, hay)
  }
  return hay
}

interface SheetViewProps {
  sheet: Tab
  state: MatState
  caption: string
  expanded: boolean
  onToggleExpand: () => void
  onCell: OnCell
  onFields: OnFields
  onRemark: OnRemark
  onAddItem: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
  onAddSection: (input: Omit<NewMatSectionInput, 'package'>) => Promise<MatItem>
}

/** One material sheet: search, filters, column view pills and expand controls above its table; item count and legend beneath it. */
function SheetView({ sheet, state, caption, expanded, onToggleExpand, onCell, onFields, onRemark, onAddItem, onAddSection }: SheetViewProps) {
  const items = state.items
  const rows = useMemo(() => items.filter((item) => item.sheet === sheet), [items, sheet])
  const sheetItems = useMemo(() => rows.filter((r) => r.kind === 'item'), [rows])
  const byId = useMemo(() => new Map(sheetItems.map((r) => [r.id, r])), [sheetItems])
  const tree = useMemo(() => sectionTree(rows), [rows])
  const [query, setQuery] = useState(''), [pic, setPic] = useState(''), [status, setStatus] = useState(''), [mark, setMark] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [view, setView] = useState<ColumnView>('all')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [sourceItemId, setSourceItemId] = useState<string | null>(null)
  const [picture, setPicture] = useState<MatPicture | null>(null)
  const [adding, setAdding] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]')) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])
  const q = useDeferredValue(query).trim().toLowerCase()
  const changed = useMemo(() => changedCells(rows, state.remarks, state.week), [rows, state.remarks, state.week])
  const options = useMemo(() => {
    const marks = (Object.keys(MARKS) as Mark[]).filter((m) => sheetItems.some((row) => effectiveMark(row) === m))
    return {
      pics: sheet === 'mep' ? EMPTY_PICS : people(sheetItems.map((row) => text(row, 'pic'))),
      statuses: distinct(sheetItems.map((row) => text(row, 'msStatus'))),
      marks, unmarked: sheetItems.some((row) => !effectiveMark(row)),
      totalCount: sheetItems.length,
    }
  }, [sheetItems, sheet])
  const active = !!(q || pic || status || mark || changedOnly)
  const matchedIds = useMemo(() => {
    if (!active) return null
    const ids = new Set<string>()
    const picKey = pic ? ownerKey(pic) : ''
    for (const row of sheetItems) {
      if (
        (!q || searchText(row).includes(q))
        && (!picKey || ownerKey(text(row, 'pic')) === picKey)
        && (!status || text(row, 'msStatus') === status)
        && (!mark || (effectiveMark(row) ?? 'none') === mark)
        && (!changedOnly || changed.has(row.id))
      ) {
        ids.add(row.id)
      }
    }
    return ids
  }, [active, sheetItems, q, pic, status, mark, changedOnly, changed])
  const shownCount = matchedIds ? matchedIds.size : options.totalCount
  const sourceItem = sourceItemId ? byId.get(sourceItemId) ?? null : null
  const toggleSection = useCallback((id: string) => setCollapsed((old) => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])
  const handleSheetCell = useCallback<OnCell>(async (id, cell, value) => {
    const item = byId.get(id)
    if (!item) {
      await onCell(id, cell, value)
      return
    }
    if (PCT_CELL_SET.has(cell)) {
      await onCell(id, cell, pctEditValue(item, cell as PctCell, value))
      return
    }
    const patch = clearPctOverridesOnStatusChange(item, { [cell]: value })
    if (Object.keys(patch).length > 1) {
      await onFields(id, patch)
    } else {
      await onCell(id, cell, value)
    }
  }, [byId, onCell, onFields])
  const expandAll = () => setCollapsed(new Set())
  const collapseAll = () => setCollapsed(new Set(rows.filter((r) => r.kind === 'section').map((r) => r.id)))
  const clear = () => { setQuery(''); setPic(''); setStatus(''); setMark(''); setChangedOnly(false) }

  return <>
    <div className="mat-toolbar">
      <label className="search-field mat-search">
        <Search size={15} aria-hidden="true"/>
        <input ref={searchRef} type="search" aria-label="Search material" placeholder="Search material" value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') } }}/>
      </label>
      {sheet !== 'mep' && <HandlerSelect value={pic} handlers={options.pics} items={sheetItems} byId={byId} changed={changedOnly ? changed : null} onChange={setPic}/>}
      <GlassSelect aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All statuses</option>{options.statuses.map((v) => <option key={v}>{v}</option>)}
      </GlassSelect>
      <GlassSelect aria-label="Mark" value={mark} onChange={(e) => setMark(e.target.value)}>
        <option value="">All marks</option>
        {options.marks.map((m) => <option key={m} value={m}>{MARKS[m]}</option>)}
        {options.unmarked && <option value="none">No mark</option>}
      </GlassSelect>
      <ChangedChip pressed={changedOnly} count={changed.size} disabled={!changedOnly && changed.size === 0} onToggle={() => setChangedOnly((v) => !v)}/>
      {active && shownCount > 0 && <button type="button" className="text-link small mat-clear" onClick={clear}>Clear filters</button>}
      <div className="view-tabs mat-col-tabs" role="group" aria-label="Columns">
        {COLUMN_VIEWS.map((v) => (
          <button key={v.id} type="button" className="view-tab" aria-pressed={v.id === view} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
      </div>
      <div className="mat-toolbar-actions">
        <button type="button" className="btn-accent mat-add-btn" onClick={() => setAdding(true)}>
          <Plus size={14} aria-hidden="true"/>Add material
        </button>
        <button type="button" className="btn-secondary" onClick={onToggleExpand}>
          {expanded ? <Minimize2 size={14} aria-hidden="true"/> : <Maximize2 size={14} aria-hidden="true"/>}
          <span className="mat-expand-label">{expanded ? 'Collapse' : 'Expand'}</span>
        </button>
        <button type="button" className="ibtn" title="Expand all sections" aria-label="Expand all sections" onClick={expandAll}><ChevronsDown size={16} aria-hidden="true"/></button>
        <button type="button" className="ibtn" title="Collapse all sections" aria-label="Collapse all sections" onClick={collapseAll}><ChevronsUp size={16} aria-hidden="true"/></button>
      </div>
    </div>
    {options.totalCount === 0
      ? <div className="mat-scroll mat-empty-scroll">
          <p className="quiet-empty">No materials on this sheet yet. They appear here once the workbook is imported.</p>
        </div>
      : active && shownCount === 0
      ? <div className="mat-scroll mat-empty-scroll">
          <p className="quiet-empty">No materials match these filters.{' '}
            <button type="button" className="text-link" onClick={clear}>Clear filters</button></p>
        </div>
      : <MatTable items={rows} week={state.week} remarks={state.remarks} log={state.log} people={state.people} view={view} matchedIds={matchedIds} caption={caption} collapsed={collapsed}
          omit={sheet === 'mep' ? MEP_OMIT : undefined} changed={changed}
          onToggle={toggleSection} onCell={handleSheetCell} onRemark={onRemark}
          onOpenSource={setSourceItemId} onPicture={setPicture}/>}
    <div className="mat-key-bar">
      <span role="status" aria-live="polite">
        {COUNT.format(shownCount)} {shownCount === 1 ? 'material' : 'materials'}
        {active && shownCount !== options.totalCount ? ` of ${COUNT.format(options.totalCount)}` : ''}
      </span>
      <ul className="mat-legend" aria-label="Legend">
        {(Object.keys(MARKS) as Mark[]).map((m) => <li key={m}><span className="mat-swatch" data-mark={m} aria-hidden="true"/>{MARKS[m]}</li>)}
        <li><span className="mat-swatch" data-mark="changed" aria-hidden="true"/>Changed this week</li>
        <li><span className="mat-swatch" data-mark="override" aria-hidden="true"/>Manual override</li>
      </ul>
    </div>
    <MatSourcePanel item={sourceItem} picOptions={options.pics} pictureOpen={!!picture}
      onClose={() => setSourceItemId(null)} onFields={onFields} onPicture={setPicture}/>
    <AddMaterialDialog open={adding} sheet={sheet} sections={tree.sections} items={sheetItems} pathOf={tree.pathOf} picOptions={options.pics}
      onClose={() => setAdding(false)} onAdd={onAddItem} onAddSection={onAddSection}/>
    <MatPictureDialog picture={picture} onClose={() => setPicture(null)}
      onEditPhotos={sourceItem ? undefined : (id) => { setPicture(null); setSourceItemId(id) }}/>
  </>
}
