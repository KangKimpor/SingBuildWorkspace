import { useId, useMemo, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { ArrowLeft, X } from '@/components/icons'
import type { NewMatItemInput, NewMatSectionInput } from './api'
import { AutoGrowTextarea } from './AutoGrowTextarea'
import { NoCombobox, suggestNextItemNo } from './NoCombobox'
import type { NoOptionItem } from './NoCombobox'
import { PicField } from './PicField'
import { StagePill, msStatusStage } from './StagePill'
import { MAX_LONG_TEXT, MAX_SHORT_TEXT, effectiveCol, formatCol, parseInput, parseTextInput } from './formulas'
import { nextSectionNo } from './stage'
import type { SectionInfo, SectionTree } from './stage'
import { MS_STATUS_OPTIONS } from './types'
import type { EditableColKey, MatItem, Sheet } from './types'

export type AddMode = 'material' | 'category' | 'location'

export interface AddMaterialDialogProps {
  open: boolean
  sheet: Extract<Sheet, 'id' | 'mep'>
  sections: SectionInfo[]
  /** This sheet's materials and where each sits: the MEP form numbers the next one and suggests what the sheet already uses. */
  items: MatItem[]
  pathOf: SectionTree['pathOf']
  picOptions: string[]
  onClose: () => void
  onAdd: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
  onAddSection?: (input: Omit<NewMatSectionInput, 'package'>) => Promise<MatItem>
}

const valueOf = (item: MatItem, col: EditableColKey) => formatCol(effectiveCol(item, col)).trim()

/** The values a column already holds, most used first; spellings that differ only in case count as one. */
function usedValues(items: MatItem[], col: EditableColKey): string[] {
  const seen = new Map<string, Map<string, number>>()
  for (const item of items) {
    const value = valueOf(item, col)
    if (!value || value.length > 40) continue
    const spellings = seen.get(value.toLowerCase()) ?? new Map<string, number>()
    spellings.set(value, (spellings.get(value) ?? 0) + 1)
    seen.set(value.toLowerCase(), spellings)
  }
  const count = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0)
  return [...seen.values()].sort((a, b) => count(b) - count(a)).map((m) => [...m].sort((a, b) => b[1] - a[1])[0]![0])
}

const MEP_UNITS = ['m', 'nr', 'set', 'pcs', 'm2']
const ID_UNITS = ['m2', 'm', 'pcs', 'set', 'nr']

/** One-tap values under a field; tapping the chosen one clears it. */
function Picks({ label, options, value, onPick }: { label: string; options: string[]; value: string; onPick: (v: string) => void }) {
  if (!options.length) return null
  return <div className="mi-add-picks" role="group" aria-label={label}>
    {options.map((o) => <button key={o} type="button" aria-pressed={value === o} onClick={() => onPick(value === o ? '' : o)}>{o}</button>)}
  </div>
}

export function AddMaterialDialog({ open, sheet, sections, items, pathOf, picOptions, onClose, onAdd, onAddSection }: AddMaterialDialogProps) {
  const [popContainer, setPopContainer] = useState<HTMLDivElement | null>(null)
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mat-scrim"/>
      <Dialog.Content className="mat-source-panel mi-add-dialog" aria-describedby={undefined}>
        {open && <AddMaterialForm sheet={sheet} sections={sections} items={items} pathOf={pathOf} picOptions={picOptions}
          portalContainer={popContainer} onClose={onClose} onAdd={onAdd} onAddSection={onAddSection}/>}
        <div ref={setPopContainer} className="mat-dialog-popovers"/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function AddMaterialForm({ sheet, sections, items, pathOf, picOptions, portalContainer, onClose, onAdd, onAddSection }: Omit<AddMaterialDialogProps, 'open'> & { portalContainer: HTMLDivElement | null }) {
  // MEP is flat: materials sit straight under a system, with a supplier and no owner (D-117).
  const mep = sheet === 'mep'
  const group = mep ? 'system' : 'section', Group = mep ? 'System' : 'Section'
  const { byId, childrenByParent, roots, hasLocations } = useMemo(() => {
    const map = new Map<string, SectionInfo>()
    const children = new Map<string | null, SectionInfo[]>()
    for (const s of sections) {
      map.set(s.id, s)
      const list = children.get(s.parent) ?? []
      list.push(s)
      children.set(s.parent, list)
    }
    return {
      byId: map,
      childrenByParent: children,
      roots: children.get(null) ?? [],
      hasLocations: sections.some((s) => s.depth >= 1),
    }
  }, [sections])

  const initRoot = roots[0]?.id ?? ''
  const initLoc = (initRoot ? childrenByParent.get(initRoot)?.[0]?.id : undefined) ?? ''
  const initCat = (initLoc ? childrenByParent.get(initLoc)?.[0]?.id : undefined) ?? ''
  const initSub = (initCat ? childrenByParent.get(initCat)?.[0]?.id : undefined) ?? ''

  const [mode, setMode] = useState<AddMode>('material')
  const [rootId, setRootId] = useState(initRoot)
  const [locationId, setLocationId] = useState(initLoc)
  const [categoryId, setCategoryId] = useState(initCat)
  const [subCategoryId, setSubCategoryId] = useState(initSub)

  // Material fields
  const [description, setDescription] = useState('')
  const [code, setCode] = useState('')
  const [no, setNo] = useState('')
  const [noEdited, setNoEdited] = useState(false)
  const [source, setSource] = useState('')
  const [pic, setPic] = useState('')
  const [location, setLocation] = useState('')
  const [brand, setBrand] = useState('')
  const [unit, setUnit] = useState('')
  const [total, setTotal] = useState('')
  const [msStatus, setMsStatus] = useState<string>('Not Yet Submit')
  const [msPlan, setMsPlan] = useState('')
  const [poPlan, setPoPlan] = useState('')
  const [arrPlan, setArrPlan] = useState('')
  const [spec, setSpec] = useState('')

  // Location / category fields
  const [secName, setSecName] = useState('')
  const [secNo, setSecNo] = useState('')
  const [secNoEdited, setSecNoEdited] = useState(false)

  // The location and category pages are reached from the material form; Back returns to the page and placement before (D-111).
  const [trail, setTrail] = useState<{ mode: AddMode; rootId: string; locationId: string; categoryId: string; subCategoryId: string }[]>([])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = useId()

  const rootLocations = useMemo(() => (rootId ? childrenByParent.get(rootId) ?? [] : []), [childrenByParent, rootId])
  const locationCategories = useMemo(() => (locationId ? childrenByParent.get(locationId) ?? [] : []), [childrenByParent, locationId])
  const categoryChildren = useMemo(() => (categoryId ? childrenByParent.get(categoryId) ?? [] : []), [childrenByParent, categoryId])

  const suggestNo = (targetMode: AddMode, rId: string, lId: string): string => {
    if (targetMode === 'category') {
      const parentId = hasLocations ? lId : rId
      if (!parentId) return ''
      const parent = byId.get(parentId) ?? null
      return nextSectionNo(parent, childrenByParent.get(parentId) ?? [])
    }
    if (targetMode === 'location') {
      const parent = rId ? byId.get(rId) ?? null : null
      return nextSectionNo(parent, childrenByParent.get(rId || null) ?? [])
    }
    return ''
  }

  const openPage = (next: Exclude<AddMode, 'material'>, root = rootId) => {
    setTrail((t) => [...t, { mode, rootId, locationId, categoryId, subCategoryId }])
    setMode(next)
    setError(null)
    setRootId(root)
    setSecName('')
    setSecNo(suggestNo(next, root, locationId))
    setSecNoEdited(false)
  }

  const goBack = () => {
    const last = trail.at(-1)
    if (!last) return
    setTrail(trail.slice(0, -1))
    setMode(last.mode)
    setRootId(last.rootId)
    setLocationId(last.locationId)
    setCategoryId(last.categoryId)
    setSubCategoryId(last.subCategoryId)
    setError(null)
    setSecName('')
    setSecNoEdited(false)
    if (last.mode !== 'material') setSecNo(suggestNo(last.mode, last.rootId, last.locationId))
  }

  const selectRoot = (nextRootId: string) => {
    setRootId(nextRootId)
    const locs = nextRootId ? childrenByParent.get(nextRootId) ?? [] : []
    const nextLoc = locs[0]?.id ?? ''
    setLocationId(nextLoc)
    const cats = nextLoc ? childrenByParent.get(nextLoc) ?? [] : []
    const nextCat = cats[0]?.id ?? ''
    setCategoryId(nextCat)
    const subs = nextCat ? childrenByParent.get(nextCat) ?? [] : []
    setSubCategoryId(subs[0]?.id ?? '')
    setError(null)
    if (mode !== 'material' && !secNoEdited) setSecNo(suggestNo(mode, nextRootId, nextLoc))
  }

  const selectLocation = (nextLocId: string) => {
    setLocationId(nextLocId)
    const cats = nextLocId ? childrenByParent.get(nextLocId) ?? [] : []
    const nextCat = cats[0]?.id ?? ''
    setCategoryId(nextCat)
    const subs = nextCat ? childrenByParent.get(nextCat) ?? [] : []
    setSubCategoryId(subs[0]?.id ?? '')
    setError(null)
    if (mode === 'category' && !secNoEdited) setSecNo(suggestNo('category', rootId, nextLocId))
  }

  const selectCategory = (nextCatId: string) => {
    setCategoryId(nextCatId)
    const subs = nextCatId ? childrenByParent.get(nextCatId) ?? [] : []
    setSubCategoryId(subs[0]?.id ?? '')
    setError(null)
  }

  const targetSectionId = subCategoryId || categoryId || locationId || rootId || null
  const sectionItems = useMemo(() => items.filter((i) => i.kind === 'item' && (
    targetSectionId
      ? pathOf.get(i.id)?.at(-1)?.id === targetSectionId
      : !pathOf.get(i.id)?.length
  )), [items, pathOf, targetSectionId])
  const existingNoItems = useMemo<NoOptionItem[]>(() => sectionItems
    .map((i) => ({ no: valueOf(i, 'no'), description: valueOf(i, 'description') }))
    .filter((i) => i.no), [sectionItems])
  const suggestedNextNo = useMemo(() => {
    const parent = targetSectionId ? byId.get(targetSectionId) : undefined
    const childNos = parent ? (childrenByParent.get(parent.id) ?? []).map((s) => s.no) : []
    return suggestNextItemNo(parent?.no ?? '', [...childNos, ...existingNoItems.map((i) => i.no)])
  }, [targetSectionId, byId, childrenByParent, existingNoItems])
  const itemNo = mep && !noEdited ? suggestedNextNo : no
  const duplicateItem = useMemo(() => {
    const clean = itemNo.trim().toLowerCase()
    if (!clean) return null
    return existingNoItems.find((i) => i.no.toLowerCase() === clean) ?? null
  }, [itemNo, existingNoItems])
  // What the sheet already uses, offered as suggestions on both sheets so the two forms behave the same (D-144).
  const used = useMemo(() => {
    const units = usedValues(items, 'unit').filter((u) => u !== '%')
    return { units: (units.length ? units : mep ? MEP_UNITS : ID_UNITS).slice(0, 5), sources: usedValues(items, 'source'), brands: usedValues(items, 'brand') }
  }, [mep, items])
  const categoryParentId = hasLocations ? (locationId || null) : (rootId || null)
  const categoryMissingParent = hasLocations ? !locationId : !rootId

  const placementTrail = useMemo(() => {
    const ids = [rootId, locationId, categoryId, subCategoryId].filter(Boolean)
    return ids.map((id) => byId.get(id)?.label).filter((v): v is string => !!v)
  }, [byId, rootId, locationId, categoryId, subCategoryId])

  const sectionPreviewTrail = useMemo(() => {
    const parentId = mode === 'category' ? categoryParentId : (rootId || null)
    const parts: string[] = []
    if (parentId) {
      if (mode === 'category' && hasLocations && rootId && byId.get(rootId)) parts.push(byId.get(rootId)!.label)
      const p = byId.get(parentId)
      if (p) parts.push(p.label)
    }
    const cleanName = secName.trim() || (mode === 'category' ? 'New category' : rootId ? 'New location' : `New ${group}`)
    const cleanNo = secNo.trim()
    parts.push([cleanNo, cleanName].filter(Boolean).join(' '))
    return parts
  }, [mode, categoryParentId, rootId, hasLocations, byId, secName, secNo, group])

  const canSubmit = mode === 'material'
    ? description.trim().length > 0 && !saving
    : secName.trim().length > 0 && !(mode === 'category' && categoryMissingParent) && !saving

  const title = mode === 'material'
    ? 'Add material'
    : mode === 'category'
    ? 'Add material category'
    : rootId ? 'Add location' : `Add ${group}`

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setError(null)

    if (mode !== 'material') {
      if (!onAddSection) { setError('Adding sections is unavailable.'); return }
      let cleanName = ''
      let cleanNo = ''
      try {
        cleanName = parseTextInput(secName, MAX_SHORT_TEXT)
        if (!cleanName) {
          setError(mode === 'category' ? 'Enter a category name.' : 'Enter a location name.')
          return
        }
        cleanNo = parseTextInput(secNo, 60)
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Check the field values and try again.')
        return
      }
      if (mode === 'category' && categoryMissingParent) {
        setError(hasLocations ? 'Select or add a location first.' : `Select or add a ${group} first.`)
        return
      }
      const parentId = mode === 'category' ? categoryParentId : (rootId || null)
      setSaving(true)
      try {
        await onAddSection({ sheet, parentId, name: cleanName, no: cleanNo || undefined })
        onClose()
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Could not create this entry.')
      } finally {
        setSaving(false)
      }
      return
    }

    let parsedTotal: number | string | null = null
    const cols: NewMatItemInput['cols'] = {}
    try {
      cols.description = parseTextInput(description, MAX_LONG_TEXT)
      if (!cols.description) { setError('Enter a material description.'); return }
      const shortFields: [keyof NewMatItemInput['cols'], string][] = [
        ['no', itemNo], ['code', code], ['location', location], ['brand', brand], ['unit', unit], ['msStatus', msStatus],
      ]
      shortFields.push(mep ? ['source', source] : ['pic', pic])
      for (const [k, raw] of shortFields) {
        const clean = parseTextInput(raw, MAX_SHORT_TEXT)
        if (clean) cols[k] = clean
      }
      const cleanSpec = parseTextInput(spec, MAX_LONG_TEXT)
      if (cleanSpec) cols.spec = cleanSpec
      if (msPlan) cols.msPlan = msPlan
      if (poPlan) cols.poPlan = poPlan
      if (arrPlan) cols.arrPlan = arrPlan
      if (total.trim()) {
        const v = parseInput('total', total)
        if (typeof v === 'number' && v < 0) { setError('BOQ quantity cannot be negative.'); return }
        parsedTotal = v
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Check the field values and try again.')
      return
    }
    setSaving(true)
    try {
      await onAdd({
        sheet,
        sectionId: targetSectionId,
        cols,
        total: parsedTotal,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not add this material.')
    } finally {
      setSaving(false)
    }
  }

  // Ctrl/Cmd+Enter adds from any field, including the description box where Enter starts a new line.
  const submitShortcut = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.requestSubmit() }
  }
  const rootLabel = rootId ? byId.get(rootId)?.label : undefined
  const locationLabel = locationId ? byId.get(locationId)?.label : undefined

  return <>
    <div className="mat-source-head">
      <div>
        <Dialog.Title className="mat-source-title">{title}</Dialog.Title>
        <p className="mat-source-sub">{sheet === 'id' ? 'ID Material' : 'MEP Material'}</p>
        {/* Last here, first on screen: the head stacks bottom-up. */}
        {trail.length > 0 && <button type="button" className="mi-add-back" onClick={goBack} disabled={saving}>
          <ArrowLeft size={13} aria-hidden="true"/>Back
        </button>}
      </div>
      <Dialog.Close className="mat-source-close" aria-label="Close add material">
        <X size={16} aria-hidden="true"/>
      </Dialog.Close>
    </div>
    {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Ctrl/Cmd+Enter submits from any field inside the form. */}
    <form id={formId} className="mat-source-body mi-add-body" onSubmit={(e) => void handleSubmit(e)} onKeyDown={submitShortcut}>
      {mode === 'material' && <>
        {/* D-144: one form for both sheets, in the order people fill it: where it goes, what it is, who tracks it and by when,
            how much, then the specification. Every field has the same size, fill and focus ring. */}
        <section className="mi-add-place" aria-label="Placement">
          <div className="mi-add-place-h">
            <span>Goes in</span>
            <small title={placementTrail.join(' › ') || 'End of sheet'}>
              {placementTrail.length ? placementTrail.join(' › ') : 'End of sheet'}
            </small>
          </div>
          <div className="mat-field">
            <div className="mi-add-field-h">
              <label htmlFor={`${formId}-sec`}>{Group}</label>
              {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('location', '')}>
                + New {group}
              </button>}
            </div>
            <select id={`${formId}-sec`} value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">No {group} (end of sheet)</option>
            </select>
          </div>
          {rootId && rootLocations.length > 0 && <div className="mat-field">
            <div className="mi-add-field-h">
              <label htmlFor={`${formId}-loc`}>Location</label>
              {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                + New location
              </button>}
            </div>
            <select id={`${formId}-loc`} value={locationId} onChange={(e) => selectLocation(e.target.value)}>
              {rootLocations.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>}
          {rootId && !rootLocations.length && onAddSection && <p className="mi-add-hint">
            <span>Added straight under <b>{rootLabel}</b>.</span>
            <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>+ Add a location</button>
          </p>}
          {locationId && locationCategories.length > 0 && <div className="mat-field">
            <div className="mi-add-field-h">
              <label htmlFor={`${formId}-cat`}>Material category</label>
              {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('category')}>
                + New category
              </button>}
            </div>
            <select id={`${formId}-cat`} value={categoryId} onChange={(e) => selectCategory(e.target.value)}>
              {locationCategories.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">Straight under this location (no category)</option>
            </select>
          </div>}
          {locationId && !locationCategories.length && onAddSection && !mep && <p className="mi-add-hint">
            <span>Added straight under <b>{locationLabel}</b>.</span>
            <button type="button" className="mi-add-inline" onClick={() => openPage('category')}>+ Add a category</button>
          </p>}
          {categoryId && categoryChildren.length > 0 && <label className="mat-field">
            <span>Sub-category</span>
            <select value={subCategoryId} onChange={(e) => setSubCategoryId(e.target.value)}>
              {categoryChildren.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">Straight under this category</option>
            </select>
          </label>}
        </section>

        <section className="mi-add-sec" aria-labelledby={`${formId}-h-mat`}>
          <h3 id={`${formId}-h-mat`}>Material</h3>
          <div className="mat-field">
            <label htmlFor={`${formId}-desc`}>Description <em className="mi-add-req">Required</em></label>
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- The form opens to add a material: its description is the first thing to type. */}
            <AutoGrowTextarea id={`${formId}-desc`} rows={2} required autoFocus placeholder={mep ? 'e.g. Fan Coil Unit (FCU)' : 'e.g. Porcelain floor tile 600×600'} value={description} maxLength={MAX_LONG_TEXT}
              onChange={(e) => { setDescription(e.target.value); setError(null) }}/>
          </div>
          <div className="mat-source-grid">
            <label className="mat-field">
              <span>Code</span>
              <input className="mat-source-mono" placeholder={mep ? 'e.g. FCU' : 'e.g. ID-FL-12'} value={code} maxLength={MAX_SHORT_TEXT} onChange={(e) => setCode(e.target.value)}/>
            </label>
            <div className="mat-field">
              <label htmlFor={`${formId}-no`}>No.</label>
              <NoCombobox
                id={`${formId}-no`}
                value={itemNo}
                placeholder={mep ? 'Numbered for you' : 'e.g. 1.1'}
                suggestedNext={suggestedNextNo}
                existingItems={existingNoItems}
                maxLength={MAX_SHORT_TEXT}
                portalContainer={portalContainer}
                onChange={(next) => { setNo(next); setNoEdited(true) }}
                onPickSuggested={(next) => {
                  if (mep) { setNo(''); setNoEdited(false) }
                  else { setNo(next); setNoEdited(true) }
                }}
              />
              {duplicateItem && (
                <p className="mi-add-no-hint" role="status">
                  Matches existing row <b>{duplicateItem.no}</b>{duplicateItem.description ? ` (${duplicateItem.description})` : ''} — adding will duplicate this No.
                </p>
              )}
            </div>
          </div>
        </section>

        <section className="mi-add-sec" aria-labelledby={`${formId}-h-track`}>
          <div className="mi-add-sec-h">
            <h3 id={`${formId}-h-track`}>Tracking</h3>
            <small>Plan dates drive the late and due alerts</small>
          </div>
          <div className="mat-source-grid">
            {mep
              ? <div className="mat-field">
                  <label htmlFor={`${formId}-source`}>Source</label>
                  <input id={`${formId}-source`} list={`${formId}-sources`} placeholder="Supplier or subcontractor" value={source} maxLength={MAX_SHORT_TEXT} onChange={(e) => setSource(e.target.value)}/>
                  <datalist id={`${formId}-sources`}>{used.sources.map((v) => <option key={v} value={v}>{v}</option>)}</datalist>
                  <Picks label="Common sources" options={used.sources.slice(0, 3)} value={source} onPick={setSource}/>
                </div>
              : <PicField label="Owner (PIC)" value={pic} options={picOptions} portalContainer={portalContainer} onChange={setPic}/>}
            <div className="mat-field">
              <label htmlFor={`${formId}-ms-status`}>Submission status</label>
              <GlassSelect
                id={`${formId}-ms-status`}
                aria-label="Submission status"
                value={msStatus}
                portalContainer={portalContainer}
                renderOption={(val) => <StagePill stage={msStatusStage(val)} label={val}/>}
                onChange={(e) => setMsStatus(e.target.value)}
              >
                {MS_STATUS_OPTIONS.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              </GlassSelect>
            </div>
          </div>
          <div className="mi-add-dates">
            <label className="mat-field">
              <span>Submit by</span>
              <input type="date" value={msPlan} onChange={(e) => setMsPlan(e.target.value)}/>
            </label>
            <label className="mat-field">
              <span>Order by</span>
              <input type="date" value={poPlan} onChange={(e) => setPoPlan(e.target.value)}/>
            </label>
            <label className="mat-field">
              <span>On site by</span>
              <input type="date" value={arrPlan} onChange={(e) => setArrPlan(e.target.value)}/>
            </label>
          </div>
        </section>

        <section className="mi-add-sec" aria-labelledby={`${formId}-h-qty`}>
          <h3 id={`${formId}-h-qty`}>Quantity</h3>
          <div className="mat-source-grid">
            <label className="mat-field">
              <span>BOQ quantity</span>
              <input inputMode="decimal" placeholder="e.g. 250" value={total} maxLength={60} onChange={(e) => setTotal(e.target.value)}/>
            </label>
            <div className="mat-field">
              <label htmlFor={`${formId}-unit`}>Unit</label>
              <input id={`${formId}-unit`} placeholder={mep ? 'e.g. m, nr, set' : 'e.g. m2, pcs, set'} value={unit} maxLength={MAX_SHORT_TEXT} onChange={(e) => setUnit(e.target.value)}/>
              <Picks label="Common units" options={used.units} value={unit} onPick={setUnit}/>
            </div>
          </div>
        </section>

        <section className="mi-add-sec" aria-labelledby={`${formId}-h-spec`}>
          <div className="mi-add-sec-h">
            <h3 id={`${formId}-h-spec`}>Specification</h3>
            <small>Optional</small>
          </div>
          <div className="mat-source-grid">
            <label className="mat-field">
              <span>Brand</span>
              <input list={`${formId}-brands`} placeholder={mep ? 'e.g. Honeywell' : 'e.g. Nippon'} value={brand} maxLength={MAX_SHORT_TEXT} onChange={(e) => setBrand(e.target.value)}/>
              <datalist id={`${formId}-brands`}>{used.brands.map((b) => <option key={b} value={b}>{b}</option>)}</datalist>
            </label>
            <label className="mat-field">
              <span>Area</span>
              <input placeholder="e.g. Lift lobby, exterior wall" value={location} maxLength={MAX_SHORT_TEXT} onChange={(e) => setLocation(e.target.value)}/>
            </label>
          </div>
          <div className="mat-field">
            <label htmlFor={`${formId}-spec`}>Specification</label>
            <AutoGrowTextarea id={`${formId}-spec`} rows={2} placeholder="Size, finish, model or standard" value={spec} maxLength={MAX_LONG_TEXT} onChange={(e) => setSpec(e.target.value)}/>
          </div>
        </section>
      </>}

      {mode === 'category' && <>
        <div className="mi-add-place">
          <div className="mi-add-place-h">
            <span>Where it belongs</span>
            <small>{sectionPreviewTrail.join(' › ')}</small>
          </div>
          <label className="mat-field">
            <span>{Group}</span>
            <select value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.length === 0 && <option value="">No {group}s yet</option>}
              {roots.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          {hasLocations && (
            rootLocations.length > 0
              ? <label className="mat-field">
                  <span>Location</span>
                  <select value={locationId} onChange={(e) => selectLocation(e.target.value)}>
                    {rootLocations.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </label>
              : <div className="mi-add-callout">
                  <span>This {group} has no locations yet.</span>
                  <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                    Add a location first
                  </button>
                </div>
          )}
          {!hasLocations && roots.length === 0 && (
            <div className="mi-add-callout">
              <span>This sheet has no {group}s yet.</span>
              <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                Add a {group} first
              </button>
            </div>
          )}
        </div>
        <div className="mi-add-sec-grid">
          <label className="mat-field">
            <span>No.</span>
            <input className="mat-source-mono" placeholder="e.g. 1.2.2" value={secNo} maxLength={60}
              onChange={(e) => { setSecNo(e.target.value); setSecNoEdited(true); setError(null) }}/>
          </label>
          <label className="mat-field">
            <span>Category name *</span>
            <input required autoFocus placeholder="e.g. Stone/Marble, Wallpaper, Glass / Mirror" value={secName} maxLength={MAX_SHORT_TEXT}
              onChange={(e) => { setSecName(e.target.value); setError(null) }}/>
          </label>
        </div>
        <p className="mi-add-note">
          Creates a new material category heading under the chosen {hasLocations ? 'location' : group} so materials can be added inside it.
        </p>
      </>}

      {mode === 'location' && <>
        <div className="mi-add-place">
          <div className="mi-add-place-h">
            <span>Where it belongs</span>
            <small>{sectionPreviewTrail.join(' › ')}</small>
          </div>
          <label className="mat-field">
            <span>{Group}</span>
            <select value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">New top-level {group}</option>
            </select>
          </label>
        </div>
        <div className="mi-add-sec-grid">
          <label className="mat-field">
            <span>No.</span>
            <input className="mat-source-mono" placeholder={rootId ? 'e.g. 1.6' : 'e.g. 8'} value={secNo} maxLength={60}
              onChange={(e) => { setSecNo(e.target.value); setSecNoEdited(true); setError(null) }}/>
          </label>
          <label className="mat-field">
            <span>{rootId ? 'Location name *' : `${Group} name *`}</span>
            <input required autoFocus placeholder={rootId ? 'e.g. L12 VIP Lounge, B1 Corridor' : mep ? 'e.g. BMS SYSTEM' : 'e.g. External Works'} value={secName} maxLength={MAX_SHORT_TEXT}
              onChange={(e) => { setSecName(e.target.value); setError(null) }}/>
          </label>
        </div>
        <p className="mi-add-note">
          {rootId
            ? `Adds a new location inside the selected ${group}. You can then add material categories or materials under it.`
            : `Adds a new top-level ${group} at the end of this sheet.`}
        </p>
      </>}
    </form>
    <div className="mat-source-foot">
      {error && <p className="mat-source-error" role="alert">{error}</p>}
      <div className="mat-source-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" form={formId} className="btn-accent" disabled={!canSubmit}>
          {saving ? 'Adding…' : mode === 'material' ? 'Add material' : mode === 'category' ? 'Add category' : rootId ? 'Add location' : `Add ${group}`}
        </button>
      </div>
    </div>
  </>
}
