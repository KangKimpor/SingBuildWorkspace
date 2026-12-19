import { Link, useLocation } from 'react-router-dom'
import { ChevronRight } from '@/components/icons'
import { BottomSheet } from '@/shell/Overlays'
import { delta, percent } from '../format'
import type { DrillRow } from './drill'

export interface ActivitySheetProps {
  row: DrillRow | null
  path: string
  handler: string
  remark: string
  onClose: () => void
}

/** Bottom sheet with one activity's full context: path, this vs previous week %, weekly change, WBS, handler and remark.
 *  An editable activity links straight to Update Progress as its handler. */
export function ActivitySheet({ row, path, handler, remark, onClose }: ActivitySheetProps) {
  const { pathname } = useLocation()
  const diff = row ? row.progress - row.previous : 0
  const sign = Math.abs(diff) < 1e-10 ? 'flat' : diff > 0 ? 'up' : 'down'
  const owner = row?.activity.handler.trim()
  // Progress and Update are sibling tabs of the project: swap the last path segment.
  const updateTo = `${pathname.replace(/\/[^/]*\/?$/, '')}/update${owner ? `?handler=${encodeURIComponent(owner)}` : ''}`
  return (
    <BottomSheet initial="large" open={!!row} onOpenChange={(open) => { if (!open) onClose() }} title={row?.activity.name ?? 'Activity'}>
      {row && (
        <div className="ph-sheet-body">
          {path && <p className="ph-sheet-path">{path}</p>}
          <dl className="ph-sheet-stats">
            <div>
              <dt>This week %</dt>
              <dd data-done={row.progress >= 1 - 1e-9 || undefined}>{percent(row.progress)}</dd>
            </div>
            <div>
              <dt>Previous week %</dt>
              <dd>{percent(row.previous)}</dd>
            </div>
            <div data-wide="true">
              <dt>Weekly change</dt>
              <dd>
                <span className="ph-sheet-change" data-sign={sign}>{delta(diff).replace(/^[▲▼] /, '')}%</span>
              </dd>
            </div>
          </dl>
          <dl className="ph-sheet-meta">
            <div>
              <dt>WBS</dt>
              <dd className="ph-sheet-wbs">{row.activity.wbs}</dd>
            </div>
            <div>
              <dt>Handler</dt>
              <dd>{handler}</dd>
            </div>
            <div>
              <dt>Remark</dt>
              <dd>{remark || '—'}</dd>
            </div>
          </dl>
          {row.activity.editable && (
            <Link className="ph-sheet-update" to={updateTo}>
              <span>Update in Update Progress</span>
              <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
            </Link>
          )}
        </div>
      )}
    </BottomSheet>
  )
}
