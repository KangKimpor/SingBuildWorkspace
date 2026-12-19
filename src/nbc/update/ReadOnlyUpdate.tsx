import { useMemo } from 'react'
import { Lock } from '@/components/icons'
import { confirmationTime, percent } from '../format'
import { activityById, changedEntries, weekLabel } from '../submissions'
import type { Handler, NbcActivity, NbcSubmission } from '../types'

/** Short banner explaining why weeks older than last week cannot be edited. */
export function ReadOnlyWeekNotice({ week }: { week: string }) {
  return (
    <div className="nbc-banner nbc-readonly-week" role="note">
      <Lock size={14} aria-hidden="true" />
      <span>
        <strong>{weekLabel(week)} is read-only.</strong> Only the current and previous reporting weeks can be edited.
      </span>
    </div>
  )
}

/** Read-only summary of a handler's submission when viewing an older reporting week on Update Progress. */
export function ReadOnlyUpdateView({
  week,
  handler,
  activities,
  submission,
  onChangeHandler,
}: {
  week: string
  handler: Handler
  activities: NbcActivity[]
  submission?: NbcSubmission
  onChangeHandler: () => void
}) {
  const byId = useMemo(() => activityById(activities), [activities])
  const changed = useMemo(() => (submission ? changedEntries(submission.entries) : []), [submission])

  return (
    <section className="nbc-update nbc-update-readonly" aria-label="Read-only past week update">
      <ReadOnlyWeekNotice week={week} />
      <div className="nbc-readonly-head">
        <div>
          <h2>{handler} · {weekLabel(week)}</h2>
          <p className="small muted">
            {submission?.status === 'confirmed' && submission.confirmedAt
              ? `Confirmed ${confirmationTime(submission.confirmedAt)} · ${changed.length} changed`
              : submission?.status === 'draft'
                ? 'Unconfirmed draft · read-only'
                : 'No confirmed update was recorded for this week.'}
          </p>
        </div>
        <button type="button" className="nbc-chip nbc-change-handler" onClick={onChangeHandler}>
          Change Handler
        </button>
      </div>
      {submission?.note && <p className="nbc-note small">{submission.note}</p>}
      {changed.length > 0 ? (
        <div className="table-scroll">
          <table className="nbc-peek-table">
            <thead>
              <tr>
                <th scope="col">WBS</th>
                <th scope="col">Activity</th>
                <th scope="col" className="nbc-num">Previous %</th>
                <th scope="col" className="nbc-num">Updated %</th>
                <th scope="col">Remark</th>
              </tr>
            </thead>
            <tbody>
              {changed.map((e) => {
                const a = byId.get(e.activityId)
                return (
                  <tr key={e.activityId}>
                    <td>{a?.wbs ?? e.activityId}</td>
                    <td>{a?.name ?? '—'}</td>
                    <td className="nbc-num">{percent(e.previous)}</td>
                    <td className="nbc-num">{percent(e.progress)}</td>
                    <td>{e.remark || '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="quiet-empty">No activity percentages changed in this week.</p>
      )}
    </section>
  )
}
