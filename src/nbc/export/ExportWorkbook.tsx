import * as Dialog from '@radix-ui/react-dialog'
import { ChevronRight, Download, X } from '@/components/icons'
import { useEffect, useState } from 'react'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { useWorkspace } from '@/data'
import { db } from '@/data/persistence'
import { useWorkspaceUI } from '@/shell/workspace'
import { addDays, openWeek } from '../submissions'
import { projectHandlers } from '../types'
import type { NbcActivity, NbcSubmission } from '../types'
import { isAreaProject, isRoomProject } from '../rooms'
import { confirmedCount, MAX_TEMPLATE_BYTES, reportFilename, reportingBlock, weeklyWorkbook, XLSX_TYPE } from './workbook'
import { areaWorkbook } from './areaWorkbook'
import { roomWorkbook } from './roomWorkbook'
import { loadReportTemplate } from './template'
import { hasReportPatch, patchWeeklyReport } from './reportPatch'
import type { PatchResult } from './reportPatch'
import type { NbcExportWorkerRequest, NbcExportWorkerResponse } from './ExportWorkbook.worker'
import './export.css'

/** Yield one paint frame so the "Preparing…" label reaches the screen before heavy export work. */
const nextFrame = () => new Promise<void>((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0))
  else setTimeout(resolve, 0)
})

let workerReqId = 0

type NbcExportWorkerSuccess = Exclude<NbcExportWorkerResponse, { error: string }>

function runNbcExportWorker(req: NbcExportWorkerRequest, transfer: Transferable[] = []): Promise<NbcExportWorkerSuccess> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./ExportWorkbook.worker.ts', import.meta.url), { type: 'module' })
    const cleanup = () => { worker.terminate() }
    worker.onmessage = (event: MessageEvent<NbcExportWorkerResponse>) => {
      cleanup()
      if ('error' in event.data) reject(new Error(event.data.error))
      else resolve(event.data)
    }
    worker.onerror = (event) => {
      cleanup()
      reject(new Error(event.message || 'Export failed.'))
    }
    worker.postMessage(req, transfer)
  })
}

export default function ExportWorkbook({ projectId, activities, submissions, onClose }: { projectId: string; activities: NbcActivity[]; submissions: NbcSubmission[]; onClose: () => void }) {
  const scope = useWorkspace(s => s.scope), current = openWeek()
  const owners = projectHandlers(projectId)
  // v2 invalidates the six-handler template cached before Vuth was added.
  const key = `nbc-report-template:v2:${scope}:${projectId}`
  const [week, setWeek] = useState(current), [template, setTemplate] = useState<{ data: ArrayBuffer; name: string } | null>(null)
  // BP02 reports one column per room and is written from the live activities, so it needs no uploaded template.
  const generated = isRoomProject(activities)
  // The weekly report the client receives is updated in place from a file chosen on this computer; the tracker workbook stays available.
  const reportable = generated && hasReportPatch(activities)
  const [format, setFormat] = useState<'report' | 'tracker'>(reportable ? 'report' : 'tracker'), [reportFile, setReportFile] = useState<{ data: ArrayBuffer; name: string } | null>(null)
  const reporting = reportable && format === 'report'
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(!generated), [error, setError] = useState('')
  const weeks = [...new Set([current, addDays(current, -7), ...submissions.filter(s => s.confirmedAt && s.weekStart <= current).map(s => s.weekStart)])].sort().reverse()
  const confirmed = confirmedCount(activities, submissions, week)
  useEffect(() => {
    if (generated) return
    let active = true
    setLoading(true); setTemplate(null); setError('')
    const source = (async () => {
      const cached = await db.reportTemplates.get(key).catch(() => undefined)
      if (cached?.data && cached.data.byteLength > 0) return { name: cached.name, data: cached.data }
      if (scope === 'guest') return cached
      const remote = await loadReportTemplate(projectId)
      if (remote.data.byteLength > 0) await db.reportTemplates.put({ id: key, name: remote.name, data: remote.data }).catch(() => {})
      return remote
    })()
    void source.then(file => { if (active && file) setTemplate(file) }).catch(() => { if (active) setError('Could not load the project report format. Close and reopen export to try again.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [key, projectId, scope, generated])
  async function choose(file: File) {
    setBusy(true); setError('')
    try {
      if (file.size > MAX_TEMPLATE_BYTES) throw new Error('Choose an XLSX template up to 10 MB.')
      const data = await file.arrayBuffer()
      weeklyWorkbook(new Uint8Array(data), activities, submissions, week)
      setTemplate({ data, name: file.name })
      try { await db.reportTemplates.put({ id: key, data, name: file.name }) }
      catch { setError('The template could not be remembered on this device. You can still export; select it again next time.') }
    } catch (error) { setError((error as Error).message) } finally { setBusy(false) }
  }
  async function chooseReport(file: File) {
    setError('')
    if (file.size > MAX_TEMPLATE_BYTES * 5) { setError('Choose a weekly report up to 50 MB.'); return }
    setReportFile({ data: await file.arrayBuffer(), name: file.name })
  }
  async function download() {
    if ((!template && !generated) || (reporting && !reportFile) || busy) return
    setBusy(true); setError('')
    try {
      await nextFrame()
      if (reporting) {
        let patched: PatchResult
        if (typeof Worker !== 'undefined') {
          const copy = reportFile!.data.slice(0)
          const res = await runNbcExportWorker({ id: ++workerReqId, kind: 'patch', template: copy, activities, submissions, week }, [copy])
          if (res.kind !== 'patch') throw new Error('Export failed.')
          patched = { ...res.result, bytes: new Uint8Array(res.buffer) }
        } else {
          patched = patchWeeklyReport(new Uint8Array(reportFile!.data), activities, submissions, week)
        }
        const link = document.createElement('a'), url = URL.createObjectURL(new Blob([patched.bytes as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
        link.href = url; link.download = reportFile!.name; link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        useWorkspaceUI.getState().notify(`Weekly report updated: ${patched.updated} percentages changed${patched.notInReport ? `, ${patched.notInReport} not in the report` : ''}`)
        onClose(); return
      }
      let outBytes: Uint8Array
      if (generated) {
        const kind = isAreaProject(activities) ? 'area' : 'room'
        if (typeof Worker !== 'undefined') {
          const res = await runNbcExportWorker({ id: ++workerReqId, kind, activities, submissions, week })
          if (res.kind !== kind) throw new Error('Export failed.')
          outBytes = new Uint8Array(res.buffer)
        } else {
          outBytes = (kind === 'area' ? areaWorkbook : roomWorkbook)(activities, submissions, week).bytes
        }
      } else {
        outBytes = weeklyWorkbook(new Uint8Array(template!.data), activities, submissions, week).bytes
      }
      const url = URL.createObjectURL(new Blob([outBytes as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
      const link = document.createElement('a'); link.href = url; link.download = reportFilename(week, projectId); link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      useWorkspaceUI.getState().notify('Weekly Excel report exported')
      onClose()
    } catch (error) { setError((error as Error).message) } finally { setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => !open && !busy && onClose()}><Dialog.Portal>
    <Dialog.Overlay className="scrim"/>
    <Dialog.Content className="event-editor project-editor glass report-sheet" data-material="thick">
      <header className="report-sheet-head">
        <div className="report-sheet-heading">
          <Dialog.Title className="report-sheet-title">Weekly client report</Dialog.Title>
          <Dialog.Description className="report-sheet-lede">{reporting ? 'Choose your weekly report on this computer. Its percentages are updated from the app; formulas, weights and layout stay as they are.' : generated ? (isAreaProject(activities) ? 'Export Overall Progress, the ID and MEP sheets and every handler sheet with one column per area.' : 'Export Overall Progress, every floor and every handler sheet with one column per room.') : 'Export the Progress sheet and every handler sheet in your workbook’s existing format.'}</Dialog.Description>
        </div>
        <Dialog.Close disabled={busy} className="report-sheet-close" aria-label="Close export"><X size={15} strokeWidth={2.75}/></Dialog.Close>
      </header>
      <form onSubmit={event => { event.preventDefault(); void download() }}>
        <p className="report-section-label" id="report-settings-label">Report</p>
        <div className="report-group" role="group" aria-labelledby="report-settings-label">
          <label className="report-row" htmlFor="export-week"><span className="report-row-label">Reporting week</span><GlassSelect id="export-week" aria-label="Reporting week" disabled={busy} value={week} onChange={event => setWeek(event.target.value)}>{weeks.map(value => <option key={value} value={value}>{reportingBlock(value)} {value.slice(0, 4)}{value === current ? ' · This week' : ''}</option>)}</GlassSelect></label>
          {reportable && <label className="report-row" htmlFor="export-format"><span className="report-row-label">Format</span><GlassSelect id="export-format" aria-label="Export format" disabled={busy} value={format} onChange={event => setFormat(event.target.value as 'report' | 'tracker')}><option value="report">Update my weekly report</option><option value="tracker">Tracker workbook</option></GlassSelect></label>}
        </div>
        {(reporting || (!generated && scope === 'guest')) && <>
          <p className="report-section-label" id="report-file-label">File</p>
          <div className="report-group" role="group" aria-labelledby="report-file-label">
            {reporting && <label className="report-row report-row-file" data-empty={!reportFile}><span className="report-row-label">Weekly report</span><span className="report-row-value">{reportFile?.name ?? 'Choose .xlsx'}</span><ChevronRight className="report-row-chevron" size={15} aria-hidden="true"/><input className="report-file-input" type="file" accept=".xlsx" aria-label="Weekly report file" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) void chooseReport(file).catch(() => setError('Could not read that file.')); event.target.value = '' }}/></label>}
            {!generated && scope === 'guest' && <label className="report-row report-row-file" data-empty={!template}><span className="report-row-label">Excel template</span><span className="report-row-value">{template?.name ?? 'Choose .xlsx'}</span><ChevronRight className="report-row-chevron" size={15} aria-hidden="true"/><input className="report-file-input" type="file" accept=".xlsx" aria-label="Weekly report template" disabled={busy || loading} onChange={event => { const file = event.target.files?.[0]; if (file) void choose(file); event.target.value = '' }}/></label>}
          </div>
        </>}
        <div className="report-notes">
          <p role="status">{confirmed} of {owners.length} handlers confirmed. {confirmed < owners.length ? 'The workbook will show the confirmation count.' : 'All handlers have confirmed this week.'} Unconfirmed draft edits are excluded.</p>
          {template && <p>Saved template: {template.name}</p>}
          <p>{reporting ? 'Only the percentage cells of the ID and MEP sheets change. Excel recalculates the report when you open it.' : generated ? (isAreaProject(activities) ? 'The report is built from the current area percentages.' : 'The report is built from the current room percentages.') : loading ? 'Loading report format…' : scope === 'guest' ? 'Choose your NBC BOQ workbook once for this demo device.' : 'The project baseline workbook format is ready to export.'}</p>
          {error && <p className="report-note-error" role="alert">{error}</p>}
        </div>
        <footer className="report-actions">
          <button className="report-primary" type="submit" disabled={(!template && !generated) || (reporting && !reportFile) || busy || loading}><Download size={16} aria-hidden="true"/>{busy ? 'Preparing…' : 'Export XLSX'}</button>
          <Dialog.Close type="button" disabled={busy} className="report-cancel">Cancel</Dialog.Close>
        </footer>
      </form>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
