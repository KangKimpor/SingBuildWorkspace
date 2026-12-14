import type { MatItem, Pkg } from './types'
import { exportToWorkbook } from './workbookExport'
import type { ExportResult } from './workbookExport'

export interface MatExportWorkerRequest {
  id: number
  file: ArrayBuffer
  pkg: Pkg
  items: MatItem[]
  remarks: Record<string, string>
  week: string
  lastWeek: string
}

export type MatExportWorkerResponse =
  | { id: number; buffer: ArrayBuffer; result: Omit<ExportResult, 'bytes'> }
  | { id: number; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MatExportWorkerRequest>) => void) | null
  postMessage: (message: MatExportWorkerResponse, transfer?: Transferable[]) => void
}

function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer
  }
  return bytes.slice().buffer
}

scope.onmessage = (event) => {
  const req = event.data
  try {
    const { bytes, ...rest } = exportToWorkbook(new Uint8Array(req.file), req.pkg, req.items, req.remarks, req.week, req.lastWeek)
    const buffer = exactBuffer(bytes)
    scope.postMessage({ id: req.id, buffer, result: rest }, [buffer])
  } catch (error) {
    scope.postMessage({ id: req.id, error: error instanceof Error ? error.message : 'Could not update that workbook.' })
  }
}
