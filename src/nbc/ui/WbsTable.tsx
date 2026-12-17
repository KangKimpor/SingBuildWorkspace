import './ui.css'
import { useEffect, useRef, useState } from 'react'
import { RowActions } from '@/components/RowActions'
import type { RowActionTarget } from '@/components/RowActions'
import type { ReactNode, UIEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronDown } from '@/components/icons'
import { ChangedDot } from '@/components/ChangedDot'
import { percent } from '../format'
import type { WbsRow } from '../wbs-table'
import type { NbcActivity } from '../types'
import { nowCellProps } from './now-cell'

export interface WbsTableProps {
  rows: WbsRow[]
  caption: string
  collapsed: ReadonlySet<string>
  onToggle: (id: string) => void
  previous: (a: NbcActivity) => number
  current: (row: WbsRow) => ReactNode
  remark?: (row: WbsRow) => ReactNode
  extra?: { header: string; cell: (row: WbsRow) => ReactNode }[]
  rowAttrs?: (row: WbsRow) => Record<string, string | boolean | undefined>
  virtual?: boolean
  scrollToId?: string
  onRowClick?: (row: WbsRow) => void
  nameSuffix?: (row: WbsRow) => ReactNode
}

/** Row height in px; keep equal to `--pp-row` in tokens.css. */
const ROW = 36

export function WbsTable({ rows, caption, collapsed, onToggle, previous, current, remark, extra = [], rowAttrs, virtual = false, scrollToId, onRowClick, nameSuffix }: WbsTableProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<RowActionTarget | null>(null)
  // oxlint-disable-next-line react/incompatible-library -- React Compiler is not enabled; this virtualizer is not memoized.
  const virtualizer = useVirtualizer({ count: virtual ? rows.length : 0, getScrollElement: () => scroll.current, estimateSize: () => ROW, measureElement: (element) => element.getBoundingClientRect().height, overscan: 12, initialRect: { width: 1200, height: 800 } })
  useEffect(() => {
    if (!virtual || !scrollToId) return
    const index = rows.findIndex((row) => row.activity.id === scrollToId)
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'center' })
  }, [virtual, scrollToId, rows, virtualizer])
  const items = virtual ? virtualizer.getVirtualItems() : rows.map((_, index) => ({ index, start: 0, end: 0 }))
  const before = virtual && items.length ? items[0]!.start : 0
  const after = virtual && items.length ? virtualizer.getTotalSize() - items.at(-1)!.end : 0
  const columns = 4 + (remark ? 1 : 0) + extra.length
  // Marks the scroller once it leaves the left edge; CSS draws the frozen-column shadow from it (as in RoomMatrix).
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget, scrolled = el.scrollLeft > 0
    if (scrolled !== ('scrolled' in el.dataset)) { if (scrolled) el.dataset.scrolled = ''; else delete el.dataset.scrolled }
  }
  return <div className="nbc-wbs-scroll" ref={scroll} onScroll={onScroll}><table className="nbc-wbs"><caption className="sr-only">{caption}</caption>
    <thead><tr><th scope="col">WBS</th><th scope="col">Description</th><th scope="col" className="nbc-num">Previous week %</th><th scope="col" className="nbc-num">This week %</th>{remark && <th scope="col">Remark</th>}{extra.map((c) => <th scope="col" key={c.header}>{c.header}</th>)}</tr></thead>
    <tbody>
      {before > 0 && <tr aria-hidden="true"><td aria-hidden="true" colSpan={columns} style={{ height: before, padding: 0, border: 0 }}/></tr>}
      {items.map(({ index }) => {
        const row = rows[index]!, a = row.activity, open = !collapsed.has(a.id), attrs = rowAttrs?.(row)
        const { 'data-who': rawWho, 'data-when': rawWhen, ...trAttrs } = attrs ?? {}
        const prev = previous(a), changed = !row.group && trAttrs['data-changed'] === 'true'
        const who = typeof rawWho === 'string' ? rawWho : undefined
        const when = typeof rawWhen === 'string' ? rawWhen : undefined
        return <tr key={a.id} data-index={index} ref={virtual ? virtualizer.measureElement : undefined} data-level={row.level} data-group={row.group} data-depth={row.group ? Math.min(row.depth, 3) : undefined} data-wbs={a.wbs} {...trAttrs} onContextMenu={event => {
          if ((event.target as HTMLElement).closest('input,textarea,[contenteditable=true]')) return
          event.preventDefault()
          setMenu({ id: a.id, title: a.name, projectId: a.projectId, nbcActivityId: a.id, x: event.clientX, y: event.clientY })
        }}>
          <td className="nbc-wbs-no" data-label="WBS">{a.wbs}</td>
          <td style={{ paddingInlineStart: `${row.depth * 16 + 8}px` }} data-label="Description"><div className="nbc-desc">
            {row.group ? <button className="nbc-toggle" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${a.wbs}`} onClick={(e) => { e.stopPropagation(); onToggle(a.id) }}><ChevronDown size={12} aria-hidden="true"/></button> : <span className="nbc-toggle-gap" aria-hidden="true">{row.depth > 0 && <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M3 1v8a2 2 0 002 2h8" strokeWidth="1.6" strokeLinecap="round"/></svg>}</span>}
            {onRowClick ? <button className="nbc-name nbc-name-button" onClick={() => onRowClick(row)}>{a.name}</button> : <span className="nbc-name">{a.name}</span>}{row.group && <span className="nbc-count">{row.leafCount}</span>}{nameSuffix?.(row)}</div>
          </td>
          <td className="nbc-num" data-label="Previous week %">{percent(prev)}</td>
          <td className="nbc-num" data-label="This week %" {...nowCellProps(row.progress, prev)}>
            {row.group ? percent(row.progress) : current(row)}
            {changed && <ChangedDot previous={percent(prev)} who={who} when={when}/>}
          </td>
          {remark && <td data-label="Remark">{row.group ? null : remark(row)}</td>}
          {extra.map((c) => <td key={c.header} data-label={c.header}>{c.cell(row)}</td>)}
        </tr>
      })}
      {after > 0 && <tr aria-hidden="true"><td aria-hidden="true" colSpan={columns} style={{ height: after, padding: 0, border: 0 }}/></tr>}
    </tbody></table><RowActions item={menu} onClose={() => setMenu(null)}/></div>
}
