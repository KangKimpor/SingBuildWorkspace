import type { NbcActivity, NbcSubmission } from '../types'
import { areaWorkbook } from './areaWorkbook'
import { patchWeeklyReport } from './reportPatch'
import type { PatchResult } from './reportPatch'
import { roomWorkbook } from './roomWorkbook'

export type NbcExportWorkerRequest =
  | { id: number; kind: 'patch'; template: ArrayBuffer; activities: NbcActivity[]; submissions: NbcSubmission[]; week: string }
  | { id: number; kind: 'area' | 'room'; activities: NbcActivity[]; submissions: NbcSubmission[]; week: string }

export type NbcExportWorkerResponse =
  | { id: number; kind: 'patch'; buffer: ArrayBuffer; result: Omit<PatchResult, 'bytes'> }
  | { id: number; kind: 'area' | 'room'; buffer: ArrayBuffer }
  | { id: number; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<NbcExportWorkerRequest>) => void) | null
  postMessage: (message: NbcExportWorkerResponse, transfer?: Transferable[]) => void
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
    if (req.kind === 'patch') {
      const { bytes, ...rest } = patchWeeklyReport(new Uint8Array(req.template), req.activities, req.submissions, req.week)
      const buffer = exactBuffer(bytes)
      scope.postMessage({ id: req.id, kind: 'patch', buffer, result: rest }, [buffer])
      return
    }
    const { bytes } = (req.kind === 'area' ? areaWorkbook : roomWorkbook)(req.activities, req.submissions, req.week)
    const buffer = exactBuffer(bytes)
    scope.postMessage({ id: req.id, kind: req.kind, buffer }, [buffer])
  } catch (error) {
    scope.postMessage({ id: req.id, error: error instanceof Error ? error.message : 'Export failed.' })
  }
}
