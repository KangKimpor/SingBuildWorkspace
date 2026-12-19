import { useEffect, useState } from 'react'
import { percent } from '@/nbc/format'
import type { SiteChangedItem } from './useSiteUpdateDraft'

interface Props {
  reportNo: string
  weekText: string
  isPastWeek: boolean
  items: SiteChangedItem[]
  lowered: number
  contribution: number
  note: string
  onNote: (note: string) => void
  error: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** Final check before confirming a Chamkarmon weekly update: matches NBC ConfirmSheet layout & keyboard UX. */
export function SiteConfirmSheet({
  reportNo,
  weekText,
  isPastWeek,
  items,
  lowered,
  contribution,
  note,
  onNote,
  error,
  busy,
  onCancel,
  onConfirm,
}: Props) {
  const [listed, setListed] = useState(false)

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onCancel])

  return (
    <div className="nbc-sheet" role="dialog" aria-label="Confirm update">
      <h3>Confirm this week’s update</h3>
      <p className="small muted">
        {reportNo} · {weekText}
        {isPastWeek && (
          <>
            {' · '}
            <strong className="nbc-late-word">Past week</strong>
          </>
        )}
      </p>
      <dl className="nbc-sheet-stats">
        <div>
          <dt>Changed</dt>
          <dd>{items.length}</dd>
        </div>
        <div>
          <dt>Overall</dt>
          <dd>
            {Math.abs(contribution) < 1e-10
              ? '0.00'
              : `${contribution > 0 ? '+' : '−'}${Math.abs(contribution * 100).toFixed(2)}`}
            %
          </dd>
        </div>
        <div>
          <dt>Lowered</dt>
          <dd>{lowered}</dd>
        </div>
      </dl>
      <label className="nbc-switch">
        <span>Show all updated tasks and percentages changed</span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={listed}
          checked={listed}
          onChange={(event) => setListed(event.target.checked)}
        />
      </label>
      {listed && (
        <ul className="nbc-sheet-list" aria-label="Updated tasks">
          {items.length === 0 ? (
            <li className="muted">No changes this week.</li>
          ) : (
            items.map((i) => (
              <li key={i.id}>
                <span>
                  <span className="nbc-wbs-no">{i.floorShort}</span> {i.name}
                </span>
                <strong>
                  {i.prev === null ? 'TBC' : percent(i.prev, 1)} →{' '}
                  {i.curr === null ? 'TBC' : percent(i.curr, 1)}
                </strong>
              </li>
            ))
          )}
        </ul>
      )}
      <label className="nbc-sheet-note">
        Weekly note (optional)
        <textarea
          maxLength={4000}
          rows={2}
          value={note}
          onChange={(event) => onNote(event.target.value)}
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="nbc-sheet-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn-accent" autoFocus disabled={busy} onClick={onConfirm}>
          {busy ? 'Confirming…' : 'Confirm'}
        </button>
      </div>
    </div>
  )
}
