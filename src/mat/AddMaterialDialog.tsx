import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { CalendarDays, X } from 'lucide-react'
import type { NewMatItemInput } from './api'
import { MAX_LONG_TEXT, MAX_SHORT_TEXT, parseInput, parseTextInput } from './formulas'
import type { SectionInfo } from './stage'
import { MS_STATUS_OPTIONS } from './types'
import type { MatItem, Sheet } from './types'

export interface AddMaterialDialogProps {
  open: boolean
  sheet: Extract<Sheet, 'id' | 'mep'>
  sections: SectionInfo[]
  picOptions: string[]
  onClose: () => void
  onAdd: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
}

export function AddMaterialDialog({ open, sheet, sections, picOptions, onClose, onAdd }: AddMaterialDialogProps) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mat-scrim"/>
      <Dialog.Content className="mat-source-panel mi-add-dialog" aria-describedby={undefined}>
        {open && <AddMaterialForm sheet={sheet} sections={sections} picOptions={picOptions} onClose={onClose} onAdd={onAdd}/>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function AddMaterialForm({ sheet, sections, picOptions, onClose, onAdd }: Omit<AddMaterialDialogProps, 'open'>) {
  const defaultSection = sections.at(0)?.id ?? ''
  const [sectionId, setSectionId] = useState(defaultSection)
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = useId()
  const picListId = useId()

  const canSubmit = description.trim().length > 0 && !saving

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setError(null)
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
        sectionId: sectionId || null,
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
        <Dialog.Title className="mat-source-title">Add material</Dialog.Title>
        <p className="mat-source-sub">{sheet === 'id' ? 'ID Material' : 'MEP Material'}</p>
      </div>
      <Dialog.Close className="mat-source-close" aria-label="Close add material">
        <X size={16} aria-hidden="true"/>
      </Dialog.Close>
    </div>
    <form id={formId} className="mat-source-body" onSubmit={(e) => void handleSubmit(e)}>
      <label className="mat-field">
        <span>Section</span>
        <select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>{'\u00A0\u00A0'.repeat(s.depth)}{s.label}</option>
          ))}
          <option value="">No section (end of sheet)</option>
        </select>
      </label>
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
          <label className="mat-field">
            <span>Owner (PIC)</span>
            <input list={picListId} placeholder="Person in charge" value={pic} maxLength={MAX_SHORT_TEXT} onChange={(e) => setPic(e.target.value)}/>
          </label>
          <datalist id={picListId}>{picOptions.map((p) => <option key={p} value={p}>{p}</option>)}</datalist>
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
          <span>Location</span>
          <input value={location} maxLength={MAX_SHORT_TEXT} onChange={(e) => setLocation(e.target.value)}/>
        </label>
      </div>
      <label className="mat-field">
        <span>Specification</span>
        <textarea rows={2} value={spec} maxLength={MAX_LONG_TEXT} onChange={(e) => setSpec(e.target.value)}/>
      </label>
    </form>
    <div className="mat-source-foot">
      {error && <p className="mat-source-error" role="alert">{error}</p>}
      <div className="mat-source-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" form={formId} className="btn-accent" disabled={!canSubmit}>
          {saving ? 'Adding…' : 'Add material'}
        </button>
      </div>
    </div>
  </>
}
