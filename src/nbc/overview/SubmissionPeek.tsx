import { useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { SidePeek } from '../ui/SidePeek'
import { StatusPill } from '../ui/StatusPill'
import { percent } from '../format'
import { activityById, submissionStatus, weekLabel } from '../submissions'
import type { NbcActivity, NbcSubmission } from '../types'

const VIRTUAL_THRESHOLD = 200
const PEEK_ROW = 34

/** Read-only view of one handler's weekly submission. */
export function SubmissionPeek({ submission, activities, now, onClose }: { submission: NbcSubmission | null; activities: NbcActivity[]; now: number; onClose: () => void }) {
  const byId = useMemo(() => (submission ? activityById(activities) : null), [submission, activities])
  const entries = submission?.entries ?? []
  const virtual = entries.length > VIRTUAL_THRESHOLD
  const scrollRef = useRef<HTMLDivElement>(null)
  // oxlint-disable-next-line react/incompatible-library -- React Compiler is not enabled; this virtualizer is not memoized.
  const virtualizer = useVirtualizer({
    count: virtual ? entries.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => PEEK_ROW,
    overscan: 12,
    initialRect: { width: 480, height: 600 },
  })
  const items = virtual ? virtualizer.getVirtualItems() : null
  const before = items && items.length ? items[0]!.start : 0
  const after = items && items.length ? virtualizer.getTotalSize() - items.at(-1)!.end : 0

  return <SidePeek open={!!submission} onOpenChange={(open) => { if (!open) onClose() }} title={submission ? `${submission.handler} · ${weekLabel(submission.weekStart)}` : 'Update'}>
    {submission && byId && <>
      <p><StatusPill status={submissionStatus(submission, submission.weekStart, activities, now)} time={submission.confirmedAt}/>{submission.status === 'draft' && <span className="small muted"> Draft</span>}</p>
      {submission.note && <p className="nbc-peek-note">{submission.note}</p>}
      <div ref={scrollRef} style={virtual ? { maxHeight: '65vh', overflow: 'auto' } : undefined}>
        <table className="nbc-peek-table"><thead><tr><th scope="col">WBS</th><th scope="col">Activity</th><th scope="col" className="nbc-num">Previous week %</th><th scope="col" className="nbc-num">This week %</th><th scope="col">Remark</th></tr></thead>
          <tbody>
            {before > 0 && <tr aria-hidden="true"><td colSpan={5} aria-hidden="true" style={{ height: before, padding: 0, border: 0 }}/></tr>}
            {(items ? items.map((v) => entries[v.index]!) : entries).map((e) => {
              const a = byId.get(e.activityId)
              return <tr key={e.activityId}><td>{a?.wbs ?? e.activityId}</td><td>{a?.name ?? '—'}</td><td className="nbc-num">{percent(e.previous)}</td><td className="nbc-num">{percent(e.progress)}</td><td>{e.remark || '—'}</td></tr>
            })}
            {after > 0 && <tr aria-hidden="true"><td colSpan={5} aria-hidden="true" style={{ height: after, padding: 0, border: 0 }}/></tr>}
          </tbody></table>
      </div>
      {!entries.length && <p className="small muted">No activities were changed.</p>}
    </>}
  </SidePeek>
}
