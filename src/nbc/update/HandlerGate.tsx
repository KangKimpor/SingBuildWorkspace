import { useMemo, useState } from 'react'
import { handlerComplete } from '../handlers'
import { submissionId } from '../submissions'
import { projectHandlers } from '../types'
import { Avatar, HandlerChanged } from '../ui/Avatar'
import type { Handler, NbcActivity, NbcSubmission } from '../types'

interface Props { projectId: string; week: string; activities: NbcActivity[]; submissions: NbcSubmission[]; onChoose: (handler: Handler) => void }

/** First step of Update Progress: say who you are before any activity can be edited. */
export function HandlerGate({ projectId, week, activities, submissions, onChoose }: Props) {
  const [picked, setPicked] = useState<Handler | null>(null)
  const items = useMemo(() => {
    const owners = projectHandlers(projectId)
    const counts = new Map<string, number>()
    for (const a of activities) {
      if (a.editable) counts.set(a.handler, (counts.get(a.handler) ?? 0) + 1)
    }
    const subById = new Map<string, NbcSubmission>()
    for (const s of submissions) subById.set(s.id, s)
    return owners.map((h) => {
      const submission = subById.get(submissionId(projectId, week, h))
      const complete = handlerComplete(activities, h)
      const count = counts.get(h) ?? 0
      const moved = !!submission && submission.entries.some((e) => Math.abs(e.progress - e.previous) > 1e-12)
      const status = complete ? 'Complete' : submission?.status === 'confirmed' ? 'Updated' : submission?.status === 'draft' && moved ? 'Draft' : 'Not yet'
      return { handler: h, complete, count, moved, status }
    })
  }, [activities, submissions, projectId, week])

  return <div className="nbc-gate">
    <h2>Who is updating?</h2>
    <div className="nbc-gate-list" role="group" aria-label="Handler">
      {items.map(({ handler: h, complete, count, moved, status }) => (
        <button key={h} type="button" aria-pressed={picked === h} disabled={complete} onClick={() => setPicked(h)}>
          <span className="nbc-radio" aria-hidden="true"/>
          {/* Name first in the DOM so it leads the button's screen-reader name; flex order puts the avatar before it. */}
          <span className="nbc-gate-name"><strong>{h}</strong><small>{count} activities</small></span>
          <span className="nbc-gate-av">
            <Avatar name={h} size="lg"/>
            {moved && <HandlerChanged badge/>}
          </span>
          <span className="nbc-pill" data-status={status}>{status}</span>
        </button>
      ))}
    </div>
    <button type="button" className="btn-accent nbc-gate-go" disabled={!picked} onClick={() => picked && onChoose(picked)}>{picked ? `Continue as ${picked}` : 'Choose a handler'}</button>
  </div>
}
