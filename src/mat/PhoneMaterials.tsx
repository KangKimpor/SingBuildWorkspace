import './mat.css'
import './phone-materials.css'
import '@/styles/apple-controls.css'
import { useDeferredValue, useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useSearchParams } from 'react-router-dom'
import { ChevronRight, ImageIcon, ImagePlus, SlidersHorizontal, X } from '@/components/icons'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { BottomSheet } from '@/shell/Overlays'
import { usePhoneHeaderPatch } from '@/shell/phoneHeader'
import { changedCells } from './changes'
import { codeOf, effectiveCol, effectiveImages, effectiveMark, formatCol, imagesPatchValue } from './formulas'
import { isLocalMatRef, MAX_IMAGES_PER_SET, uploadMatImage, useMatImageSrc } from './images'
import { MatSyncBanner } from './MatSyncBanner'
import { canonicalOwners, ownerKey, ownerList } from './owners'
import {
  addDaysIso,
  ATTENTION,
  effectivePatch,
  nextOf,
  onsitePatch,
  PROC_NONE,
  PROC_STAGES,
  procurementOf,
  procurementPatch,
  qtyOf,
  sectionTree,
  STAGE,
  stageOf,
  STAGES,
  SUB_STAGES,
  submissionOf,
  submissionPatch,
  todayIso,
} from './stage'
import type { ProcStage, StageId, SubStage } from './stage'
import { remarkKey, useMat } from './store'
import type { FieldKey, FieldValue, ImageSet, MatItem, Pkg, Sheet, Team } from './types'
import { MARK_LABELS } from './types'
import { MatLoading } from './MatLoading'

type Tab = Extract<Sheet, 'id' | 'mep'>
type QuickFilter = 'all' | 'late' | 'review' | 'changed'
type Mark = NonNullable<MatItem['data']['mark']>

const SHEETS: { id: Tab; label: string }[] = [
  { id: 'id', label: 'ID Material' },
  { id: 'mep', label: 'MEP Material' },
]
const PAGE_SIZE = 60
const COUNT = new Intl.NumberFormat('en-US')
const QTY = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const shortDay = (iso: string) => DAY_MONTH.format(new Date(`${iso}T00:00:00`))
/** "13 – 19 Dec": the seven-day window starting on a material week's Sunday. */
function weekWindow(weekIso: string): string {
  if (!/^20\d\d-\d\d-\d\d$/.test(weekIso)) return weekIso
  const endIso = addDaysIso(weekIso, 6)
  if (weekIso.slice(0, 7) === endIso.slice(0, 7)) return `${Number(weekIso.slice(8, 10))} – ${shortDay(endIso)}`
  if (weekIso.slice(0, 4) === endIso.slice(0, 4)) return `${shortDay(weekIso)} – ${shortDay(endIso)}`
  return `${DAY_MONTH_YEAR.format(new Date(`${weekIso}T00:00:00`))} – ${DAY_MONTH_YEAR.format(new Date(`${endIso}T00:00:00`))}`
}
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

function stageTone(stage: StageId | ProcStage): 'ok' | 'info' | 'warn' | 'bad' | undefined {
  if (stage === 'onsite' || stage === 'approved') return 'ok'
  if (stage === 'revise') return 'bad'
  if (stage === 'review' || stage === 'waiting' || stage === 'partial') return 'warn'
  if (stage === 'ordered' || stage === 'production' || stage === 'shipping') return 'info'
  return undefined
}

function stageLabel(stage: StageId | ProcStage): string {
  if (stage === 'none') return PROC_NONE.label
  return STAGE[stage].label
}

function formatQty(item: MatItem): string {
  const q = qtyOf(item)
  if (q.total > 0) {
    const unit = q.unit ? ` ${q.unit}` : ''
    return `${QTY.format(q.onsite)} / ${QTY.format(q.total)}${unit}`
  }
  if (q.totalText) return q.totalText
  return ''
}

function pastNotesFor(remarks: Record<string, string>, itemId: string, team: Team, currentWeek: string) {
  const prefix = `${itemId}:${team}:`
  return Object.entries(remarks)
    .filter(([key, body]) => key.startsWith(prefix) && key !== `${prefix}${currentWeek}` && body.trim().length > 0)
    .map(([key, body]) => ({ week: key.slice(prefix.length), body }))
    .sort((a, b) => b.week.localeCompare(a.week))
}

function Thumb({ srcRef, alt }: { srcRef?: string; alt: string }) {
  const src = useMatImageSrc(srcRef ?? '', !!srcRef)
  if (!srcRef || !src) {
    return (
      <span className="ph-mat-thumb" aria-hidden="true">
        <ImageIcon size={18} strokeWidth={1.75} />
      </span>
    )
  }
  return (
    <span className="ph-mat-thumb">
      <img loading="lazy" decoding="async" width={48} height={48} src={src} alt={alt} />
    </span>
  )
}

function PhotoTile({
  srcRef,
  alt,
  onOpen,
  onRemove,
}: {
  srcRef: string
  alt: string
  onOpen: (ref: string, alt: string) => void
  onRemove: () => void
}) {
  const src = useMatImageSrc(srcRef)
  return (
    <div className="ph-mat-photo-tile">
      <button type="button" className="ph-mat-photo-open" aria-label={`View ${alt}`} onClick={() => onOpen(srcRef, alt)}>
        {src ? <img loading="lazy" decoding="async" width={96} height={96} src={src} alt={alt} /> : null}
      </button>
      <button type="button" className="ph-mat-photo-remove" aria-label={`Remove ${alt}`} onClick={onRemove}>
        <span className="ph-mat-photo-remove-badge" aria-hidden="true">
          <X size={14} strokeWidth={2.2} />
        </span>
      </button>
      {isLocalMatRef(srcRef) && <span className="ph-mat-photo-pending">Queued</span>}
    </div>
  )
}

function PhotoViewer({ picture, onClose }: { picture: { ref: string; alt: string } | null; onClose: () => void }) {
  const src = useMatImageSrc(picture?.ref ?? '', !!picture)
  return (
    <Dialog.Root open={!!picture} onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ph-mat-lightbox-scrim" />
        <Dialog.Content
          className="ph-mat-lightbox"
          aria-describedby={undefined}
          onClick={(e) => {
            if (
              e.target === e.currentTarget ||
              (e.target instanceof HTMLElement && e.target.classList.contains('ph-mat-lightbox-stage'))
            ) {
              onClose()
            }
          }}
        >
          <Dialog.Title className="sr-only">{picture?.alt ?? 'Material photo'}</Dialog.Title>
          <Dialog.Close className="ph-mat-lightbox-close" aria-label="Close photo">
            <X size={20} strokeWidth={2.2} aria-hidden="true" />
          </Dialog.Close>
          <div className="ph-mat-lightbox-stage">
            {src && <img className="ph-mat-lightbox-img" src={src} alt={picture?.alt ?? ''} />}
          </div>
          {picture?.alt && (
            <p className="ph-mat-lightbox-caption">{picture.alt}</p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

interface DetailSheetProps {
  item: MatItem
  sectionPath: string
  week: string
  remarks: Record<string, string>
  online: boolean
  onClose: () => void
  onFields: (id: string, patch: Partial<Record<FieldKey, FieldValue>>) => Promise<unknown>
  onRemark: (id: string, team: Team, body: string) => Promise<void>
  onPicture: (pic: { ref: string; alt: string }) => void
}

function MaterialDetailSheet({
  item,
  sectionPath,
  week,
  remarks,
  online,
  onClose,
  onFields,
  onRemark,
  onPicture,
}: DetailSheetProps) {
  const today = todayIso()
  const code = codeOf(item) || 'Material'
  const description = formatCol(effectiveCol(item, 'description')).trim()
  const location = formatCol(effectiveCol(item, 'location')).trim()
  const brand = formatCol(effectiveCol(item, 'brand')).trim()
  const spec = formatCol(effectiveCol(item, 'spec')).trim()
  const pic = item.sheet === 'mep' ? '' : formatCol(effectiveCol(item, 'pic')).trim()
  const subStage = submissionOf(item)
  const procStage = procurementOf(item)
  const qty = qtyOf(item)
  const next = nextOf(item, today)

  const [onsiteDraft, setOnsiteDraft] = useState(() => String(qty.onsite))
  const [noteTeam, setNoteTeam] = useState<Team>('pm')
  const savedNote = remarks[remarkKey(item.id, noteTeam, week)] ?? ''
  const [noteDrafts, setNoteDrafts] = useState<Partial<Record<Team, string>>>({})
  const noteDraft = noteDrafts[noteTeam] ?? savedNote
  const [uploading, setUploading] = useState<ImageSet | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; tone?: 'error' | 'warn' } | null>(null)
  const [saving, setSaving] = useState(false)
  const [popContainer, setPopContainer] = useState<HTMLDivElement | null>(null)

  const pastNotes = useMemo(() => pastNotesFor(remarks, item.id, noteTeam, week), [remarks, item.id, noteTeam, week])

  async function applyPatch(patch: Partial<Record<FieldKey, FieldValue>>, label: string) {
    const minimal = effectivePatch(item, patch)
    if (Object.keys(minimal).length === 0) return
    setSaving(true)
    setFeedback(null)
    try {
      await onFields(item.id, minimal)
      setFeedback(online
        ? { text: `${label} saved.` }
        : { text: `${label} saved on device — will sync when online.`, tone: 'warn' })
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Could not save.', tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmissionChange(nextSub: SubStage) {
    await applyPatch(submissionPatch(item, nextSub, todayIso()), 'Submission status')
  }

  async function handleProcurementChange(nextProc: Exclude<ProcStage, 'partial'>) {
    await applyPatch(procurementPatch(item, nextProc, todayIso()), 'Procurement status')
  }

  async function handleOnsiteSave() {
    const num = Number(onsiteDraft.trim())
    if (!Number.isFinite(num) || num < 0) {
      setFeedback({ text: 'Enter a valid non-negative quantity.', tone: 'error' })
      return
    }
    await applyPatch(onsitePatch(item, num, todayIso()), 'On-site quantity')
  }

  async function handlePhotoUpload(set: ImageSet, e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return
    const existing = effectiveImages(item, set)
    if (existing.length >= MAX_IMAGES_PER_SET) {
      setFeedback({ text: `At most ${MAX_IMAGES_PER_SET} photos per group.`, tone: 'error' })
      return
    }
    setUploading(set)
    setFeedback(null)
    try {
      const added: string[] = []
      for (const file of files) {
        if (existing.length + added.length >= MAX_IMAGES_PER_SET) break
        const ref = await uploadMatImage(item.id, set, file)
        added.push(ref)
      }
      if (added.length > 0) {
        const nextList = [...existing, ...added]
        await onFields(item.id, { [set]: imagesPatchValue(item, set, nextList) })
        const anyLocal = added.some(isLocalMatRef)
        setFeedback(anyLocal
          ? { text: 'Photo saved on device — will upload when online.', tone: 'warn' }
          : { text: added.length === 1 ? 'Photo added.' : `${added.length} photos added.` })
      }
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Could not add photo.', tone: 'error' })
    } finally {
      setUploading(null)
    }
  }

  async function handlePhotoRemove(set: ImageSet, index: number) {
    const existing = effectiveImages(item, set)
    const nextList = existing.filter((_, i) => i !== index)
    await applyPatch({ [set]: imagesPatchValue(item, set, nextList) }, 'Photo removed')
  }

  async function handleSaveNote() {
    setSaving(true)
    setFeedback(null)
    try {
      await onRemark(item.id, noteTeam, noteDraft.trim())
      setFeedback(online
        ? { text: 'Note saved.' }
        : { text: 'Note saved on device — will sync when online.', tone: 'warn' })
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Could not save note.', tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const factEntries: [string, string][] = [
    ...(location ? [['Location', location] as [string, string]] : []),
    ...(brand ? [['Brand', brand] as [string, string]] : []),
    ...(spec ? [['Spec', spec] as [string, string]] : []),
    ...(pic ? [['PIC', pic] as [string, string]] : []),
    ...(qty.total > 0 || qty.totalText
      ? [['Quantity', formatQty(item)] as [string, string]]
      : []),
    ...(next && !next.done
      ? [['Next step', next.date ? `${next.label} (${next.date})` : next.label] as [string, string]]
      : []),
  ]

  const onsiteDirty = onsiteDraft.trim() !== String(qty.onsite)
  const noteDirty = noteDraft.trim() !== savedNote.trim()

  return (
    <BottomSheet open initial="large" title={code} onOpenChange={(open) => { if (!open) onClose() }}>
      <div className="ph-mat-detail">
        <div className="ph-mat-detail-head">
          <div className="ph-mat-detail-head-row">
            <span className="ph-mat-code">{code}</span>
            <span className="ph-mat-save-pill" data-tone={saving ? 'info' : !online ? 'warn' : (onsiteDirty || noteDirty) ? 'warn' : 'ok'}>
              {saving
                ? 'Saving…'
                : !online
                  ? 'Offline · saves on device'
                  : (onsiteDirty || noteDirty)
                    ? 'Unsaved changes'
                    : 'Up to date'}
            </span>
          </div>
          {description && <p className="ph-mat-detail-desc">{description}</p>}
          {sectionPath && <p className="ph-mat-detail-path">{sectionPath}</p>}
        </div>

        {feedback && (
          <p className="ph-mat-feedback" data-tone={feedback.tone} role={feedback.tone === 'error' ? 'alert' : 'status'}>
            {feedback.text}
          </p>
        )}

        {factEntries.length > 0 && (
          <dl className="ph-mat-facts">
            {factEntries.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}

        <section className="ph-mat-section" aria-label="Status">
          <h3>Status</h3>
          <div className="ph-mat-status-grid">
            <label className="ph-mat-field">
              <span>Submission</span>
              <GlassSelect
                aria-label="Submission status"
                value={subStage}
                disabled={saving}
                portalContainer={popContainer}
                onChange={(e) => void handleSubmissionChange(e.target.value as SubStage)}
              >
                {SUB_STAGES.map((s) => (
                  <option key={s} value={s}>{STAGE[s].label}</option>
                ))}
              </GlassSelect>
            </label>

            <label className="ph-mat-field">
              <span>Procurement</span>
              <GlassSelect
                aria-label="Procurement status"
                value={procStage}
                disabled={saving}
                portalContainer={popContainer}
                onChange={(e) => {
                  const val = e.target.value as ProcStage
                  if (val !== 'partial') void handleProcurementChange(val)
                }}
              >
                {procStage === 'partial' && <option value="partial">{STAGE.partial.label}</option>}
                {PROC_STAGES.filter((s): s is Exclude<ProcStage, 'partial'> => s !== 'partial').map((s) => (
                  <option key={s} value={s}>{stageLabel(s)}</option>
                ))}
              </GlassSelect>
            </label>

            {(qty.total > 0 || qty.onsite > 0) && (
              <label className="ph-mat-field">
                <span className="ph-mat-field-label">
                  <span>On site quantity</span>
                  <span className="ph-mat-field-state" data-tone={onsiteDirty ? 'warn' : 'ok'}>
                    {onsiteDirty ? 'Unsaved' : 'Saved'}
                  </span>
                </span>
                <div className="ph-mat-qty-row">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    aria-label="On site quantity"
                    value={onsiteDraft}
                    onChange={(e) => setOnsiteDraft(e.target.value)}
                  />
                  {qty.unit && <span className="ph-mat-qty-unit">/ {QTY.format(qty.total)} {qty.unit}</span>}
                  <button
                    type="button"
                    className="btn-secondary ph-mat-action-btn"
                    disabled={saving || !onsiteDirty}
                    onClick={() => void handleOnsiteSave()}
                  >
                    Save
                  </button>
                </div>
              </label>
            )}
          </div>
        </section>

        <section className="ph-mat-section" aria-label="Photos">
          <h3>Photos</h3>
          {([
            ['image', 'Submission photos'],
            ['sample', 'Approved sample photos'],
          ] as const).map(([set, label]) => {
            const list = effectiveImages(item, set)
            const full = list.length >= MAX_IMAGES_PER_SET
            const busy = uploading === set
            return (
              <div key={set} className="ph-mat-photo-group" data-set={set}>
                <div className="ph-mat-photo-head">
                  <span>{label}</span>
                  <span className="muted">{list.length}/{MAX_IMAGES_PER_SET}</span>
                </div>
                {list.length > 0 && (
                  <div className="ph-mat-thumbs">
                    {list.map((ref, idx) => (
                      <PhotoTile
                        key={`${ref}-${idx}`}
                        srcRef={ref}
                        alt={`${code} ${label} ${idx + 1}`}
                        onOpen={(r, a) => onPicture({ ref: r, alt: a })}
                        onRemove={() => void handlePhotoRemove(set, idx)}
                      />
                    ))}
                  </div>
                )}
                {!full && (
                  <div className="ph-mat-photo-actions">
                    <label className="ph-mat-upload-btn">
                      <ImagePlus size={16} aria-hidden="true" />
                      <span>{busy ? 'Saving…' : 'Take photo'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        capture="environment"
                        disabled={!!uploading}
                        aria-label={`Take ${label.toLowerCase()}`}
                        onChange={(e) => void handlePhotoUpload(set, e)}
                      />
                    </label>
                    <label className="ph-mat-upload-btn">
                      <ImageIcon size={16} aria-hidden="true" />
                      <span>Choose photo</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        multiple
                        disabled={!!uploading}
                        aria-label={`Choose ${label.toLowerCase()}`}
                        onChange={(e) => void handlePhotoUpload(set, e)}
                      />
                    </label>
                  </div>
                )}
              </div>
            )
          })}
        </section>

        <section className="ph-mat-section" aria-label="Notes">
          <h3>Notes</h3>
          <div className="ph-mat-note-tabs" role="group" aria-label="Note team">
            <button type="button" aria-pressed={noteTeam === 'pm'} onClick={() => setNoteTeam('pm')}>PM team</button>
            <button type="button" aria-pressed={noteTeam === 'purchase'} onClick={() => setNoteTeam('purchase')}>Procurement</button>
          </div>
          <div className="ph-mat-field">
            <label className="ph-mat-field-label" htmlFor="ph-mat-note-input">
              <span>This week ({weekWindow(week)})</span>
              <span className="ph-mat-field-state" data-tone={noteDirty ? 'warn' : 'ok'}>
                {noteDirty ? 'Unsaved draft' : 'Saved'}
              </span>
            </label>
            <textarea
              id="ph-mat-note-input"
              rows={3}
              maxLength={2000}
              placeholder={`Add ${noteTeam === 'pm' ? 'PM' : 'procurement'} note…`}
              value={noteDraft}
              onChange={(e) => setNoteDrafts((old) => ({ ...old, [noteTeam]: e.target.value }))}
            />
          </div>
          <button
            type="button"
            className="btn-accent ph-mat-action-btn"
            disabled={saving || !noteDirty}
            onClick={() => void handleSaveNote()}
          >
            Save note
          </button>
          {pastNotes.length > 0 && (
            <ul className="ph-mat-past-notes" aria-label="Previous notes">
              {pastNotes.map((n) => (
                <li key={n.week}>
                  <strong>{n.week === addDaysIso(week, -7) ? 'Last week · ' : ''}{weekWindow(n.week)}</strong>
                  <span>{n.body}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <div ref={setPopContainer} className="mat-dialog-popovers"/>
    </BottomSheet>
  )
}

/** Mobile-first Material List for site staff: search, filters, quick status updates, camera photo capture, and notes. */
export default function PhoneMaterials({ pkg }: { pkg: Pkg }) {
  const [params, setParams] = useSearchParams()
  const {
    state,
    error,
    saveStatus,
    online,
    pendingCount,
    queueError,
    refresh,
    retryPending,
    discardPending,
    setFields,
    setRemark,
  } = useMat(pkg)

  const [query, setQuery] = useState('')
  const [quick, setQuick] = useState<QuickFilter>('all')
  const [stageFilter, setStageFilter] = useState('')
  const [picFilter, setPicFilter] = useState('')
  const [markFilter, setMarkFilter] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterPopContainer, setFilterPopContainer] = useState<HTMLDivElement | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [picture, setPicture] = useState<{ ref: string; alt: string } | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE)

  usePhoneHeaderPatch({ search: { value: query, onChange: setQuery, placeholder: 'Search material' } })

  const hasMep = useMemo(
    () => pkg !== 'bp02' && (state ? state.items.some((i) => i.sheet === 'mep') : pkg === 'bp03' || pkg === 'bp04'),
    [pkg, state],
  )
  const sheets = hasMep ? SHEETS : SHEETS.slice(0, 1)
  const sheetParam = params.get('s')
  const tab: Tab = hasMep && sheetParam === 'mep' ? 'mep' : 'id'
  const setTab = (next: Tab) => {
    setVisibleLimit(PAGE_SIZE)
    setParams((prev) => {
      const copy = new URLSearchParams(prev)
      copy.set('s', next)
      return copy
    }, { replace: true })
  }

  const today = todayIso()
  const rows = useMemo(() => (state ? state.items.filter((i) => i.sheet === tab) : []), [state, tab])
  const sheetItems = useMemo(() => rows.filter((r) => r.kind === 'item'), [rows])
  const byId = useMemo(() => new Map(sheetItems.map((i) => [i.id, i])), [sheetItems])
  const tree = useMemo(() => sectionTree(rows), [rows])
  const changed = useMemo(
    () => (state ? changedCells(rows, state.remarks, state.week) : new Map()),
    [rows, state],
  )

  const counts = useMemo(() => {
    let late = 0, review = 0
    for (const item of sheetItems) {
      if (ATTENTION[0].test(item, today)) late++
      const st = stageOf(item)
      if (st === 'review' || st === 'revise') review++
    }
    return { all: sheetItems.length, late, review, changed: changed.size }
  }, [sheetItems, today, changed])

  const picOptions = useMemo(() => {
    if (tab === 'mep') return []
    return ownerList(canonicalOwners(sheetItems.map((i) => formatCol(effectiveCol(i, 'pic')).trim())))
  }, [sheetItems, tab])

  const markOptions = useMemo(
    () => (Object.keys(MARK_LABELS) as Mark[]).filter((m) => sheetItems.some((i) => effectiveMark(i) === m)),
    [sheetItems],
  )

  const q = useDeferredValue(query).trim().toLowerCase()
  const filtered = useMemo(() => {
    const picKey = picFilter ? ownerKey(picFilter) : ''
    return sheetItems.filter((item) => {
      if (q && !searchText(item).includes(q)) return false
      if (quick === 'late' && !ATTENTION[0].test(item, today)) return false
      if (quick === 'review') {
        const st = stageOf(item)
        if (st !== 'review' && st !== 'revise') return false
      }
      if (quick === 'changed' && !changed.has(item.id)) return false
      if (stageFilter && stageOf(item) !== stageFilter) return false
      if (picKey && ownerKey(formatCol(effectiveCol(item, 'pic')).trim()) !== picKey) return false
      if (markFilter && (effectiveMark(item) ?? 'none') !== markFilter) return false
      return true
    })
  }, [sheetItems, q, quick, today, changed, stageFilter, picFilter, markFilter])

  const visibleItems = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit])
  const grouped = useMemo(() => {
    const groups: { key: string; title: string; items: MatItem[] }[] = []
    const byKey = new Map<string, { key: string; title: string; items: MatItem[] }>()
    for (const item of visibleItems) {
      const path = tree.pathOf.get(item.id) ?? []
      const label = path.length > 0 ? path.map((s) => s.label).join(' › ') : 'Materials'
      let group = byKey.get(label)
      if (!group) {
        group = { key: label, title: label, items: [] }
        byKey.set(label, group)
        groups.push(group)
      }
      group.items.push(item)
    }
    return groups
  }, [visibleItems, tree])

  const extraFilterCount = (stageFilter ? 1 : 0) + (picFilter ? 1 : 0) + (markFilter ? 1 : 0)
  const hasAnyFilter = !!(q || quick !== 'all' || extraFilterCount > 0)
  const clearFilters = () => {
    setQuery('')
    setQuick('all')
    setStageFilter('')
    setPicFilter('')
    setMarkFilter('')
  }

  const selectedItem = selectedId ? byId.get(selectedId) ?? null : null
  const selectedPath = selectedItem
    ? (tree.pathOf.get(selectedItem.id) ?? []).map((s) => s.label).join(' › ')
    : ''

  if (!state) {
    return (
      <section className="ph-mat" aria-label="Material list">
        <MatSyncBanner
          online={online}
          pendingCount={pendingCount}
          saveStatus={saveStatus}
          queueError={queueError}
          onRetry={retryPending}
          onDiscard={discardPending}
        />
        {error ? (
          <p className="mat-error" role="alert">
            Could not load the material list. {error}{' '}
            <button type="button" className="text-link" onClick={() => void refresh()}>Try again</button>
          </p>
        ) : (
          <MatLoading compact />
        )}
      </section>
    )
  }

  return (
    <section className="ph-mat" aria-label="Material list">
      {sheets.length > 1 && (
        <nav className="ph-mat-sheets" aria-label="Material sheet">
          {sheets.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === tab ? 'page' : undefined}
              onClick={() => setTab(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
      )}

      <MatSyncBanner
        online={online}
        pendingCount={pendingCount}
        saveStatus={saveStatus}
        queueError={queueError}
        onRetry={retryPending}
        onDiscard={discardPending}
      />

      {error && <p className="mat-error" role="alert">Could not refresh. {error}</p>}

      <div className="ph-mat-bar">
        <div className="ph-mat-chips-wrap">
          <div className="ph-mat-chips" role="group" aria-label="Quick filters">
            <button type="button" className="ph-mat-chip" aria-pressed={quick === 'all'} onClick={() => setQuick('all')}>
              All {COUNT.format(counts.all)}
            </button>
            <button type="button" className="ph-mat-chip" data-tone="bad" aria-pressed={quick === 'late'} onClick={() => setQuick((v) => v === 'late' ? 'all' : 'late')}>
              Late {COUNT.format(counts.late)}
            </button>
            <button type="button" className="ph-mat-chip" aria-pressed={quick === 'review'} onClick={() => setQuick((v) => v === 'review' ? 'all' : 'review')}>
              Review {COUNT.format(counts.review)}
            </button>
            <button type="button" className="ph-mat-chip" aria-pressed={quick === 'changed'} onClick={() => setQuick((v) => v === 'changed' ? 'all' : 'changed')}>
              Changed {COUNT.format(counts.changed)}
            </button>
          </div>
        </div>
        <button
          type="button"
          className="nbc-chip ph-filter-btn ph-mat-filter-btn"
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen(true)}
        >
          <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>Filter</span>
          {extraFilterCount > 0 && <span className="nbc-filters-count">{extraFilterCount}</span>}
        </button>
      </div>

      <p className="ph-mat-count" role="status" aria-live="polite">
        {COUNT.format(filtered.length)} {filtered.length === 1 ? 'material' : 'materials'}
        {hasAnyFilter && filtered.length !== sheetItems.length ? ` of ${COUNT.format(sheetItems.length)}` : ''}
      </p>

      {filtered.length === 0 ? (
        <div className="ph-empty-box">
          <p className="ph-empty">
            {sheetItems.length === 0
              ? 'No materials on this sheet yet.'
              : 'No materials match these filters.'}
          </p>
          {hasAnyFilter && (
            <button type="button" className="btn-secondary" onClick={clearFilters}>Clear filters</button>
          )}
        </div>
      ) : (
        <div className="ph-mat-groups">
          {grouped.map((group) => (
            <div key={group.key} className="ph-mat-group">
              <h3 className="ph-mat-section-title">{group.title}</h3>
              <ul className="ph-mat-list" aria-label={group.title}>
                {group.items.map((item) => {
                  const code = codeOf(item)
                  const desc = formatCol(effectiveCol(item, 'description')).trim()
                  const brand = formatCol(effectiveCol(item, 'brand')).trim()
                  const location = formatCol(effectiveCol(item, 'location')).trim()
                  const brandLocation = [brand, location].filter(Boolean).join(' · ')
                  const sub = submissionOf(item)
                  const proc = procurementOf(item)
                  const stage = stageOf(item)
                  const next = nextOf(item, today)
                  const imgs = [...effectiveImages(item, 'image'), ...effectiveImages(item, 'sample')]
                  const qty = qtyOf(item)
                  const qtyText = formatQty(item)
                  const qtyRatio = qty.total > 0 ? Math.min(1, Math.max(0, qty.onsite / qty.total)) : 0
                  const late = next.diff !== null && next.diff < 0
                  const soon = next.diff !== null && next.diff >= 0 && next.diff <= 14
                  return (
                    <li key={item.id} className="ph-mat-item">
                      <button
                        type="button"
                        className="ph-mat-row"
                        onClick={() => setSelectedId(item.id)}
                      >
                        <Thumb srcRef={imgs[0]} alt={code || desc || 'Material'} />
                        <span className="ph-mat-row-body">
                          <span className="ph-mat-row-top">
                            <span className="ph-mat-code">{code || desc || 'Material'}</span>
                            {changed.has(item.id) && <span className="ph-mat-dot" aria-label="Changed this week" />}
                            {late && (
                              <span className="ph-mat-due" data-tone="bad">Late · {Math.abs(next.diff!)}d</span>
                            )}
                            {!late && soon && (
                              <span className="ph-mat-due" data-tone="warn">Due {next.diff === 0 ? 'today' : `in ${next.diff}d`}</span>
                            )}
                          </span>
                          {code && desc && <span className="ph-mat-desc">{desc}</span>}
                          {brandLocation && <span className="ph-mat-sub">{brandLocation}</span>}
                          <span className="ph-mat-row-meta">
                            <span className="ph-mat-pill" data-tone={stageTone(stage)}>
                              {proc === 'none' ? STAGE[sub].label : stageLabel(proc)}
                            </span>
                            {qtyText && <span className="ph-mat-qty-text">{qtyText}</span>}
                            {imgs.length > 0 && <span className="ph-mat-photo-count">{imgs.length} {imgs.length === 1 ? 'photo' : 'photos'}</span>}
                          </span>
                          {qty.total > 0 && (
                            <span className="ph-mat-progress" aria-hidden="true">
                              <span
                                className="ph-mat-progress-fill"
                                data-complete={qtyRatio >= 1 ? 'true' : undefined}
                                style={{ transform: `scaleX(${qtyRatio.toFixed(4)})` }}
                              />
                            </span>
                          )}
                        </span>
                        <ChevronRight size={18} strokeWidth={1.75} className="ph-mat-chev" aria-hidden="true" />
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}

          {filtered.length > visibleLimit && (
            <button
              type="button"
              className="btn-secondary ph-mat-more"
              onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
            >
              Show more ({COUNT.format(filtered.length - visibleLimit)} remaining)
            </button>
          )}
        </div>
      )}

      <BottomSheet open={filterOpen} title="Filter materials" onOpenChange={setFilterOpen}>
        <div className="ph-mat-filter-form">
          <label className="ph-mat-field">
            <span>Stage</span>
            <GlassSelect aria-label="Stage filter" value={stageFilter} portalContainer={filterPopContainer} onChange={(e) => setStageFilter(e.target.value)}>
              <option value="">All stages</option>
              {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </GlassSelect>
          </label>
          {picOptions.length > 0 && (
            <label className="ph-mat-field">
              <span>Person in charge</span>
              <GlassSelect aria-label="Handler filter" value={picFilter} portalContainer={filterPopContainer} onChange={(e) => setPicFilter(e.target.value)}>
                <option value="">All handlers</option>
                {picOptions.map((p) => <option key={p} value={p}>{p}</option>)}
              </GlassSelect>
            </label>
          )}
          {markOptions.length > 0 && (
            <label className="ph-mat-field">
              <span>Mark</span>
              <GlassSelect aria-label="Mark filter" value={markFilter} portalContainer={filterPopContainer} onChange={(e) => setMarkFilter(e.target.value)}>
                <option value="">All marks</option>
                {markOptions.map((m) => <option key={m} value={m}>{MARK_LABELS[m]}</option>)}
                <option value="none">No mark</option>
              </GlassSelect>
            </label>
          )}
          <div className="ph-mat-filter-actions">
            <button type="button" className="btn-secondary" onClick={() => { clearFilters(); setFilterOpen(false) }}>
              Clear filters
            </button>
            <button type="button" className="btn-accent" onClick={() => setFilterOpen(false)}>
              Done
            </button>
          </div>
        </div>
        <div ref={setFilterPopContainer} className="mat-dialog-popovers"/>
      </BottomSheet>

      {selectedItem && (
        <MaterialDetailSheet
          key={selectedItem.id}
          item={selectedItem}
          sectionPath={selectedPath}
          week={state.week}
          remarks={state.remarks}
          online={online}
          onClose={() => setSelectedId(null)}
          onFields={setFields}
          onRemark={setRemark}
          onPicture={setPicture}
        />
      )}

      <PhotoViewer picture={picture} onClose={() => setPicture(null)} />
    </section>
  )
}
