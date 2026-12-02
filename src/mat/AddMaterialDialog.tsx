import { useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, CalendarDays, X } from '@/components/icons'
import type { NewMatItemInput, NewMatSectionInput } from './api'
import { PicField } from './PicField'
import { MAX_LONG_TEXT, MAX_SHORT_TEXT, parseInput, parseTextInput } from './formulas'
import { nextSectionNo } from './stage'
import type { SectionInfo } from './stage'
import { MS_STATUS_OPTIONS } from './types'
import type { MatItem, Sheet } from './types'

export type AddMode = 'material' | 'category' | 'location'

export interface AddMaterialDialogProps {
  open: boolean
  sheet: Extract<Sheet, 'id' | 'mep'>
  sections: SectionInfo[]
  picOptions: string[]
  onClose: () => void
  onAdd: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
  onAddSection?: (input: Omit<NewMatSectionInput, 'package'>) => Promise<MatItem>
}

export function AddMaterialDialog({ open, sheet, sections, picOptions, onClose, onAdd, onAddSection }: AddMaterialDialogProps) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mat-scrim"/>
      <Dialog.Content className="mat-source-panel mi-add-dialog" aria-describedby={undefined}>
        {open && <AddMaterialForm sheet={sheet} sections={sections} picOptions={picOptions}
          onClose={onClose} onAdd={onAdd} onAddSection={onAddSection}/>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function AddMaterialForm({ sheet, sections, picOptions, onClose, onAdd, onAddSection }: Omit<AddMaterialDialogProps, 'open'>) {
  const { byId, childrenByParent, roots, hasLocations, hasCategories } = useMemo(() => {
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
      hasCategories: sections.some((s) => s.depth >= 2),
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
    const cleanName = secName.trim() || (mode === 'category' ? 'New category' : rootId ? 'New location' : 'New section')
    const cleanNo = secNo.trim()
    parts.push([cleanNo, cleanName].filter(Boolean).join(' '))
    return parts
  }, [mode, categoryParentId, rootId, hasLocations, byId, secName, secNo])

  const canSubmit = mode === 'material'
    ? description.trim().length > 0 && !saving
    : secName.trim().length > 0 && !(mode === 'category' && categoryMissingParent) && !saving

  const title = mode === 'material'
    ? 'Add material'
    : mode === 'category'
    ? 'Add material category'
    : rootId ? 'Add location' : 'Add section'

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
        setError(hasLocations ? 'Select or add a location first.' : 'Select or add a section first.')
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
        ['no', no], ['code', code], ['location', location], ['brand', brand], ['unit', unit], ['msStatus', msStatus],
      ]
      if (sheet !== 'mep') shortFields.push(['pic', pic])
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
    <form id={formId} className="mat-source-body" onSubmit={(e) => void handleSubmit(e)}>
      {mode === 'material' && <>
        <div className="mi-add-place">
          <div className="mi-add-place-h">
            <span>Placement</span>
            <small title={placementTrail.join(' › ') || 'End of sheet'}>
              {placementTrail.length ? placementTrail.join(' › ') : 'End of sheet'}
            </small>
          </div>
          <div className="mat-field">
            <div className="mi-add-field-h">
              <label htmlFor={`${formId}-sec`}>Section</label>
              {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('location', '')}>
                + New section
              </button>}
            </div>
            <select id={`${formId}-sec`} value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">No section (end of sheet)</option>
            </select>
          </div>
          {rootId && (rootLocations.length > 0 || hasLocations || !!onAddSection) && (
            <div className="mat-field">
              <div className="mi-add-field-h">
                <label htmlFor={`${formId}-loc`}>Location</label>
                {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                  + New location
                </button>}
              </div>
              {rootLocations.length > 0
                ? <select id={`${formId}-loc`} value={locationId} onChange={(e) => selectLocation(e.target.value)}>
                    {rootLocations.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                : <div className="mi-add-empty-lvl">
                    <span>No locations in this section yet — material will be added directly under this section.</span>
                    {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                      + Add location
                    </button>}
                  </div>}
            </div>
          )}
          {locationId && (locationCategories.length > 0 || hasCategories || !!onAddSection) && (
            <div className="mat-field">
              <div className="mi-add-field-h">
                <label htmlFor={`${formId}-cat`}>Material category</label>
                {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('category')}>
                  + New category
                </button>}
              </div>
              {locationCategories.length > 0
                ? <select id={`${formId}-cat`} value={categoryId} onChange={(e) => selectCategory(e.target.value)}>
                    {locationCategories.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    <option value="">Direct under this location (no category)</option>
                  </select>
                : <div className="mi-add-empty-lvl">
                    <span>No categories in this location yet — material will be added directly under this location.</span>
                    {onAddSection && <button type="button" className="mi-add-inline" onClick={() => openPage('category')}>
                      + Add category
                    </button>}
                  </div>}
            </div>
          )}
          {categoryId && categoryChildren.length > 0 && (
            <label className="mat-field">
              <span>Sub-category</span>
              <select value={subCategoryId} onChange={(e) => setSubCategoryId(e.target.value)}>
                {categoryChildren.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                <option value="">Direct under this category</option>
              </select>
            </label>
          )}
        </div>
        <label className="mat-field">
          <span>Description *</span>
          <textarea rows={2} required autoFocus placeholder="e.g. Porcelain floor tile 600×600" value={description} maxLength={MAX_LONG_TEXT}
            onChange={(e) => { setDescription(e.target.value); setError(null) }}/>
        </label>
        <div className="mat-source-grid">
          <label className="mat-field">
            <span>Code</span>
            <input className="mat-source-mono" placeholder="e.g. ID-FL-12" value={code} maxLength={MAX_SHORT_TEXT} onChange={(e) => setCode(e.target.value)}/>
          </label>
          <label className="mat-field">
            <span>No.</span>
            <input placeholder="Optional" value={no} maxLength={MAX_SHORT_TEXT} onChange={(e) => setNo(e.target.value)}/>
          </label>
        </div>
        <div className="mat-source-grid">
          {sheet !== 'mep' && <>
            <PicField label="Owner (PIC)" value={pic} options={picOptions} onChange={setPic}/>
          </>}
          <label className="mat-field">
            <span>Submission status</span>
            <select value={msStatus} onChange={(e) => setMsStatus(e.target.value)}>
              {MS_STATUS_OPTIONS.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
            </select>
          </label>
        </div>
        <div className="mi-add-plans">
          <div className="mi-add-plans-h"><CalendarDays size={13} aria-hidden="true"/><span>Key plan dates</span><small>Tracks late & due alerts</small></div>
          <div className="mi-add-plans-grid">
            <label className="mat-field">
              <span>Submission plan</span>
              <input type="date" value={msPlan} onChange={(e) => setMsPlan(e.target.value)}/>
            </label>
            <label className="mat-field">
              <span>Order plan</span>
              <input type="date" value={poPlan} onChange={(e) => setPoPlan(e.target.value)}/>
            </label>
            <label className="mat-field">
              <span>Arrival plan</span>
              <input type="date" value={arrPlan} onChange={(e) => setArrPlan(e.target.value)}/>
            </label>
          </div>
        </div>
        <div className="mat-source-grid">
          <label className="mat-field">
            <span>BOQ Quantity</span>
            <input inputMode="decimal" placeholder="e.g. 250 or As per BOQ" value={total} maxLength={60} onChange={(e) => setTotal(e.target.value)}/>
          </label>
          <label className="mat-field">
            <span>Unit</span>
            <input placeholder="e.g. m², pcs, set" value={unit} maxLength={MAX_SHORT_TEXT} onChange={(e) => setUnit(e.target.value)}/>
          </label>
        </div>
        <div className="mat-source-grid">
          <label className="mat-field">
            <span>Brand</span>
            <input value={brand} maxLength={MAX_SHORT_TEXT} onChange={(e) => setBrand(e.target.value)}/>
          </label>
          <label className="mat-field">
            <span>Area / Location detail</span>
            <input placeholder="e.g. Lift lobby, male WC" value={location} maxLength={MAX_SHORT_TEXT} onChange={(e) => setLocation(e.target.value)}/>
          </label>
        </div>
        <label className="mat-field">
          <span>Specification</span>
          <textarea rows={2} value={spec} maxLength={MAX_LONG_TEXT} onChange={(e) => setSpec(e.target.value)}/>
        </label>
      </>}

      {mode === 'category' && <>
        <div className="mi-add-place">
          <div className="mi-add-place-h">
            <span>Where it belongs</span>
            <small>{sectionPreviewTrail.join(' › ')}</small>
          </div>
          <label className="mat-field">
            <span>Section</span>
            <select value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.length === 0 && <option value="">No sections yet</option>}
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
                  <span>This section has no locations yet.</span>
                  <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                    Add a location first
                  </button>
                </div>
          )}
          {!hasLocations && roots.length === 0 && (
            <div className="mi-add-callout">
              <span>This sheet has no sections yet.</span>
              <button type="button" className="mi-add-inline" onClick={() => openPage('location')}>
                Add a section first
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
          Creates a new material category heading under the chosen {hasLocations ? 'location' : 'section'} so materials can be added inside it.
        </p>
      </>}

      {mode === 'location' && <>
        <div className="mi-add-place">
          <div className="mi-add-place-h">
            <span>Where it belongs</span>
            <small>{sectionPreviewTrail.join(' › ')}</small>
          </div>
          <label className="mat-field">
            <span>Section</span>
            <select value={rootId} onChange={(e) => selectRoot(e.target.value)}>
              {roots.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              <option value="">New top-level section</option>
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
            <span>{rootId ? 'Location name *' : 'Section name *'}</span>
            <input required autoFocus placeholder={rootId ? 'e.g. L12 VIP Lounge, B1 Corridor' : 'e.g. External Works'} value={secName} maxLength={MAX_SHORT_TEXT}
              onChange={(e) => { setSecName(e.target.value); setError(null) }}/>
          </label>
        </div>
        <p className="mi-add-note">
          {rootId
            ? 'Adds a new location inside the selected section. You can then add material categories or materials under it.'
            : 'Adds a new top-level section at the end of this sheet.'}
        </p>
      </>}
    </form>
    <div className="mat-source-foot">
      {error && <p className="mat-source-error" role="alert">{error}</p>}
      <div className="mat-source-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" form={formId} className="btn-accent" disabled={!canSubmit}>
          {saving ? 'Adding…' : mode === 'material' ? 'Add material' : mode === 'category' ? 'Add category' : rootId ? 'Add location' : 'Add section'}
        </button>
      </div>
    </div>
  </>
}
