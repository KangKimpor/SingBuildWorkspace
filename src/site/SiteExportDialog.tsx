import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { ChevronRight, X } from '@/components/icons'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import { sortWeeks } from './calc'
import { generateSiteWorkbook, patchSiteWorkbook, siteWorkbookFilename, XLSX_MIME } from './workbookExport'
import type { SiteTracker, SiteWeek } from './types'
import '@/nbc/export/export.css'

export function SiteExportDialog({
  tracker,
  weeks,
  initialWeekStart,
  onClose,
}: {
  tracker: SiteTracker
  weeks: readonly SiteWeek[]
  initialWeekStart: string
  onClose: () => void
}) {
  const sortedDesc = [...sortWeeks(weeks)].reverse()
  const [weekStart, setWeekStart] = useState(initialWeekStart)
  const [mode, setMode] = useState<'patch' | 'fresh'>('patch')
  const [file, setFile] = useState<{ data: ArrayBuffer; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [popContainer, setPopContainer] = useState<HTMLDivElement | null>(null)

  const selected = sortedDesc.find((w) => w.weekStart === weekStart) ?? sortedDesc[0]

  async function chooseFile(picked: File) {
    setError('')
    if (picked.size > 30 * 1024 * 1024) {
      setError('Choose a workbook up to 30 MB.')
      return
    }
    setFile({ data: await picked.arrayBuffer(), name: picked.name })
  }

  async function handleExport() {
    if (!selected || busy) return
    if (mode === 'patch' && !file) return
    setBusy(true)
    setError('')
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      let outBytes: Uint8Array
      let filename: string
      let toastMsg: string

      if (mode === 'patch') {
        const res = patchSiteWorkbook(new Uint8Array(file!.data), tracker, weeks, selected.weekStart)
        outBytes = res.bytes
        filename = file!.name
        toastMsg = `Workbook updated: ${res.sheetsUpdated} sheets, ${res.cellsWritten} cells written`
      } else {
        outBytes = generateSiteWorkbook(tracker, weeks, selected.weekStart)
        filename = siteWorkbookFilename(selected.reportNo, selected.weekStart)
        toastMsg = `Exported ${filename}`
      }

      const url = URL.createObjectURL(new Blob([outBytes as Uint8Array<ArrayBuffer>], { type: XLSX_MIME }))
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      useWorkspaceUI.getState().notify(toastMsg)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="event-editor project-editor glass report-sheet" data-material="thick">
          <div ref={setPopContainer}>
            <header className="report-sheet-head">
              <div className="report-sheet-heading">
                <Dialog.Title className="report-sheet-title">Export to workbook</Dialog.Title>
                <Dialog.Description className="report-sheet-lede">
                  {mode === 'patch'
                    ? 'Updates all yellow sheets in your Chamkarmon Site Progress Tracking workbook.'
                    : 'Generates a fresh .xlsx workbook with all yellow sheets and formulas.'}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="report-sheet-close" aria-label="Close" disabled={busy}>
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </header>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void handleExport()
              }}
            >
              <div className="report-group">
                <div className="report-row">
                  <span className="report-row-label">Reporting week</span>
                  <div className="report-row-value">
                    <GlassSelect
                      aria-label="Reporting week"
                      value={weekStart}
                      onChange={(e) => setWeekStart(e.target.value)}
                      portalContainer={popContainer}
                    >
                      {sortedDesc.map((w) => (
                        <option key={w.weekStart} value={w.weekStart}>
                          {w.reportNo} · {weekLabel(w.weekStart)}
                        </option>
                      ))}
                    </GlassSelect>
                  </div>
                </div>

                <div className="report-row">
                  <span className="report-row-label">Format</span>
                  <div className="report-row-value">
                    <GlassSelect
                      aria-label="Export format"
                      value={mode}
                      onChange={(e) => { setMode(e.target.value as 'patch' | 'fresh'); setError('') }}
                      portalContainer={popContainer}
                    >
                      <option value="patch">Update existing workbook (keeps charts)</option>
                      <option value="fresh">Generate fresh workbook (.xlsx)</option>
                    </GlassSelect>
                  </div>
                </div>

                {mode === 'patch' && (
                  <label className="report-row report-row-file" data-empty={!file || undefined}>
                    <span className="report-row-label">Workbook file</span>
                    <span className="report-row-value">
                      {file ? file.name : 'Choose .xlsx file…'}
                    </span>
                    <ChevronRight size={15} className="report-row-chevron" aria-hidden="true" />
                    <input
                      className="report-file-input"
                      type="file"
                      accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      disabled={busy}
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) void chooseFile(f)
                        e.currentTarget.value = ''
                      }}
                    />
                  </label>
                )}
              </div>

              {error && (
                <div className="report-notes" role="alert">
                  <p className="report-note-error">{error}</p>
                </div>
              )}

              <footer className="report-actions">
                <button type="button" className="report-cancel" disabled={busy} onClick={onClose}>Cancel</button>
                <button
                  type="submit"
                  className="report-primary"
                  disabled={busy || (mode === 'patch' && !file)}
                >
                  {busy ? 'Preparing…' : 'Export XLSX'}
                </button>
              </footer>
            </form>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
