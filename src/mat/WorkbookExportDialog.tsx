import * as Dialog from '@radix-ui/react-dialog'
import { useMemo, useState } from 'react'
import { ChevronRight, Download, X } from '@/components/icons'
import { addDays, openWeek } from '@/nbc/submissions'
import { reportingBlock } from '@/nbc/export/workbook'
import '@/nbc/export/export.css'
import { changedCells } from './changes'
import type { MatState } from './store'
import { todayIso } from './stage'
import type { Pkg } from './types'
import type { ExportResult } from './workbookExport'
import type { MatExportWorkerRequest, MatExportWorkerResponse } from './workbookExport.worker'

export interface ExportNote { text: string; tone: 'success' | 'error'; detail?: string[] }
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

let matWorkerReqId = 0

function runMatExportWorker(req: MatExportWorkerRequest): Promise<ExportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./workbookExport.worker.ts', import.meta.url), { type: 'module' })
    const cleanup = () => { worker.terminate() }
    worker.onmessage = (event: MessageEvent<MatExportWorkerResponse>) => {
      cleanup()
      if ('error' in event.data) reject(new Error(event.data.error))
      else resolve({ ...event.data.result, bytes: new Uint8Array(event.data.buffer) })
    }
    worker.onerror = (event) => {
      cleanup()
      reject(new Error(event.message || 'Could not update that workbook.'))
    }
    worker.postMessage(req, [req.file])
  })
}

/**
 * "Export to workbook" (D-60, sheet D-135): choose this package's workbook, get it back with the app's changes written
 * into it. Laid out like the weekly client report sheet. The work runs in the browser; the workbook never leaves the computer.
 */
export function WorkbookExportDialog({ pkg, state, onDone, onClose }: {
  pkg: Pkg; state: MatState; onDone: (note: ExportNote) => void; onClose: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = pkg.toUpperCase()
  const sheets = pkg === 'bp02' ? 'ID Material' : 'ID and MEP Material'
  const changed = useMemo(() => changedCells(state.items.filter((i) => i.kind === 'item'), state.remarks, state.week).size, [state])
  const thisWeek = state.week === openWeek()
  const weekLabel = useMemo(() => { try { return `${reportingBlock(state.week)} ${state.week.slice(0, 4)}` } catch { return state.week } }, [state.week])

  async function run() {
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      const buffer = await file.arrayBuffer()
      // Let "Preparing…" paint before starting work (and before fallback unzip when Workers are unavailable).
      await new Promise((resolve) => setTimeout(resolve, 30))
      const { exportToWorkbook, updatedName } = await import('./workbookExport')
      const result = typeof Worker !== 'undefined'
        ? await runMatExportWorker({
          id: ++matWorkerReqId,
          file: buffer,
          pkg,
          items: state.items,
          remarks: state.remarks,
          week: state.week,
          lastWeek: addDays(state.week, -7),
        })
        : exportToWorkbook(new Uint8Array(buffer), pkg, state.items, state.remarks, state.week, addDays(state.week, -7))
      const missing = result.notFound.length
      const tail = [
        missing ? `${missing} ${missing === 1 ? 'material is' : 'materials are'} not in this workbook.` : '',
        result.photos ? 'Photos stay in the app.' : '',
      ].filter(Boolean).join(' ')
      const detail = missing ? result.notFound : undefined
      if (!result.cells) {
        onDone({ text: `The workbook already has every change from the app. ${tail}`.trim(), tone: 'success', detail })
        onClose()
        return
      }
      const link = document.createElement('a'), url = URL.createObjectURL(new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
      link.href = url
      link.download = updatedName(file.name, todayIso())
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      onDone({
        text: `Saved ${link.download}: ${result.cells} ${result.cells === 1 ? 'cell' : 'cells'} updated on ${result.materials} ${result.materials === 1 ? 'material' : 'materials'}. ${tail}`.trim(),
        tone: 'success', detail,
      })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update that workbook.')
    } finally {
      setBusy(false)
    }
  }

  return <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}><Dialog.Portal>
    <Dialog.Overlay className="scrim"/>
    <Dialog.Content className="event-editor project-editor glass report-sheet" data-material="thick">
      <header className="report-sheet-head">
        <div className="report-sheet-heading">
          <Dialog.Title className="report-sheet-title">Export to workbook</Dialog.Title>
          <Dialog.Description className="report-sheet-lede">Choose the {name} material workbook on this computer. The app’s changes are written into it; formulas, formatting and layout stay as they are.</Dialog.Description>
        </div>
        <Dialog.Close disabled={busy} className="report-sheet-close" aria-label="Close export"><X size={15} strokeWidth={2.75}/></Dialog.Close>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void run() }}>
        <p className="report-section-label" id="mat-export-summary-label">Export</p>
        <div className="report-group" role="group" aria-labelledby="mat-export-summary-label">
          <div className="report-row" data-static=""><span className="report-row-label">Package</span><span className="report-row-value">{name} · {sheets}</span></div>
          <div className="report-row" data-static=""><span className="report-row-label">Week</span><span className="report-row-value">{weekLabel}{thisWeek ? ' · This week' : ''}</span></div>
        </div>
        <p className="report-section-label" id="mat-export-file-label">File</p>
        <div className="report-group" role="group" aria-labelledby="mat-export-file-label">
          <label className="report-row report-row-file" data-empty={!file}>
            <span className="report-row-label">Material workbook</span>
            <span className="report-row-value">{file?.name ?? 'Choose .xlsx'}</span>
            <ChevronRight className="report-row-chevron" size={15} aria-hidden="true"/>
            <input className="report-file-input" type="file" accept=".xlsx" aria-label={`${name} workbook to update`} disabled={busy}
              onChange={(event) => { const next = event.target.files?.[0]; event.target.value = ''; if (next) { setFile(next); setError('') } }}/>
          </label>
        </div>
        <div className="report-notes">
          <p role="status">{changed === 0 ? 'No materials changed this week.' : `${changed} ${changed === 1 ? 'material' : 'materials'} changed this week.`} Every value that differs from the workbook is updated.</p>
          <p>Photos stay in the app. The workbook never leaves this computer, and you get a copy named with today’s date.</p>
          {error && <p className="report-note-error" role="alert">{error}</p>}
        </div>
        <footer className="report-actions">
          <button className="report-primary" type="submit" disabled={!file || busy}><Download size={16} aria-hidden="true"/>{busy ? 'Preparing…' : 'Export XLSX'}</button>
          <Dialog.Close type="button" disabled={busy} className="report-cancel">Cancel</Dialog.Close>
        </footer>
      </form>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
