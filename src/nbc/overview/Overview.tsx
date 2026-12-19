import './overview.css'
import { useEffect, useMemo, useState } from 'react'
import type { ProjectSummary } from '@/data'
import { calculate } from '../progress'
import { handlerComplete } from '../handlers'
import { addDays, openWeek } from '../submissions'
import { percent } from '../format'
import { daysToCompletion, projectPlan, planDate, plannedProgress } from '../plan'
import { projectHandlers } from '../types'
import type { NbcActivity, NbcSubmission, NbcWeekSummary } from '../types'
import { deadlineNote } from '../update/deadline'
import Trend from '../Trend'
import { Breakdown, breakdownRows } from './Breakdown'
import { usePhone } from '@/shell/usePhone'
import { Collapsible } from '../mobile/Collapsible'
import type { BreakdownField } from './Breakdown'
import { HandlerTable } from './HandlerTable'
import { activityTags } from '../tags'

const GROUPS = [['location', 'Floor'], ['area', 'Work area']] as const
const pts = (n: number) => `${Math.abs(n * 100).toFixed(2)} pts`

export default function Overview({ project, activities, submissions, summaries, baseline, overall: known, selectedWeek, values }: { project: ProjectSummary; activities: NbcActivity[]; submissions: NbcSubmission[]; summaries: NbcWeekSummary[]; baseline: Map<string, number>; /** Project roll-up, when the caller already has it. */ overall?: number; /** Reporting week currently selected in the Week Dial. Defaults to openWeek(). */ selectedWeek?: string; /** Optional leaf progress map for past weeks so `activities` keeps its array identity and caches stay warm. */ values?: ReadonlyMap<string, number> }) {
  const [now, setNow] = useState(Date.now)
  const [group, setGroup] = useState<BreakdownField>('location'), phone = usePhone()
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer) }, [])
  // Floor and area inherited from parent rows; a grouping with no tagged activity is left out.
  const tags = useMemo(() => activityTags(activities), [activities])
  const groups = useMemo(() => {
    const leaves = activities.filter((a) => a.editable), has = (f: BreakdownField) => leaves.some((a) => tags.get(a.id)?.[f])
    return GROUPS.filter(([key]) => has(key))
  }, [activities, tags])
  const shown = groups.some(([key]) => key === group) ? group : groups[0]?.[0] ?? 'location'
  const overall = useMemo(() => { if (known !== undefined) return known; try { return calculate(activities, values).overall } catch { return 0 } }, [known, activities, values])
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Phnom_Penh' })
  const openWk = openWeek(new Date(now))
  const current = selectedWeek ?? openWk
  const isPastWeek = current < openWk
  const asOfDate = isPastWeek ? addDays(current, 6) : today
  const owners = projectHandlers(project.id)
  const active = owners.filter((h) => !handlerComplete(activities, h, values))
  const updated = active.filter((h) => submissions.some((s) => s.handler === h && s.weekStart === current && s.status === 'confirmed'))
  const thisWeek = summaries.find((s) => s.weekStart === current), lastWeek = summaries.find((s) => s.weekStart === addDays(current, -7))
  const plan = projectPlan(project.id)
  const planned = plan ? plannedProgress(asOfDate, plan.points) : null, gap = planned === null ? null : overall - planned, days = plan ? daysToCompletion(asOfDate, plan.completion) : null
  const deadline = deadlineNote(current, now)
  const rows = useMemo(() => breakdownRows(shown, activities, baseline, tags, values), [shown, activities, baseline, tags, values])
  // Phones name the furthest-behind row on the closed breakdown; reuse the single memoized roll-up.
  const behind = phone ? rows[0]?.name ?? '' : ''
  const seg = groups.length > 1 && <div className="nbc-seg" role="group" aria-label="Breakdown grouping">{groups.map(([key, label]) => <button key={key} aria-pressed={shown === key} onClick={() => setGroup(key)}>{label}</button>)}</div>
  const breakdown = (limit?: number) => <div className="nbc-breakdowns"><Breakdown field={shown} activities={activities} previous={baseline} tags={tags} rows={rows} limit={limit} week={isPastWeek ? current : undefined} values={values}/></div>
  // Phone notes stay on one line in a half-width tile.
  const note = (long: string, short: string) => phone ? short : long
  const weekWord = isPastWeek ? 'that week' : 'this week'
  return <div className="nbc-overview">
    <section className="nbc-kpis" aria-label="Project snapshot">
      <div className="nbc-kpi"><span className="nbc-kpi-label">Overall progress</span><strong className="nbc-kpi-value">{percent(overall)}</strong><span className="nbc-kpi-note small muted">{thisWeek ? `${thisWeek.overall >= thisWeek.previous ? '+' : '−'}${pts(thisWeek.overall - thisWeek.previous)} ${weekWord}` : lastWeek ? `${isPastWeek ? 'Prev week' : 'Last week'} ${percent(lastWeek.overall)}` : note('No confirmed week yet', 'No confirmed week')}</span></div>
      <div className="nbc-kpi"><span className="nbc-kpi-label">Versus plan</span>{gap === null || planned === null ? <><strong className="nbc-kpi-value">No plan</strong><span className="nbc-kpi-note small muted">{note('No planned curve supplied', 'No planned curve')}</span></> : <><strong className="nbc-kpi-value" data-tone={gap < -0.04 ? 'bad' : gap < -0.01 ? 'warn' : 'ok'}>{percent(Math.abs(gap))} {gap < 0 ? 'behind' : 'ahead'}</strong><span className="nbc-kpi-note small muted">{note(`Plan: ${percent(planned)} by ${isPastWeek ? 'week end' : 'now'}`, `Plan ${percent(planned)}`)}</span></>}</div>
      <div className="nbc-kpi"><span className="nbc-kpi-label">Completion deadline</span>{plan && days !== null ? <><strong className="nbc-kpi-value">{planDate(plan.completion)}</strong><span className="nbc-kpi-note small" data-tone={days < 0 ? 'bad' : undefined}>{days < 0 ? `${-days} days overdue` : days === 0 ? 'Due today' : `${days} days left`}</span></> : <><strong className="nbc-kpi-value">Not set</strong><span className="nbc-kpi-note small muted">{note('No contract dates supplied', 'No contract dates')}</span></>}</div>
      <div className="nbc-kpi"><span className="nbc-kpi-label">Weekly reporting</span><strong className="nbc-kpi-value" data-tone={!isPastWeek && deadline.late && updated.length < active.length ? 'bad' : undefined}>{isPastWeek ? note('Past week', 'Past') : deadline.late ? note('Deadline passed', 'Closed') : deadline.text.split(' · ')[1]}</strong><span className="nbc-kpi-note small muted">{active.length ? note(`${updated.length} of ${active.length} handlers updated ${weekWord}`, `${updated.length} of ${active.length} updated`) : note('All handler work is complete', 'All work complete')}</span></div>
    </section>
    {phone ? <div className="ph-group">
      <Collapsible title="Progress curve" summary={percent(overall)}><Trend summaries={summaries} today={today} plan={plan} selectedWeek={current}/></Collapsible>
      <Collapsible title="Handler contributions" summary={active.length ? `${updated.length} of ${active.length} updated` : 'All complete'}><HandlerTable projectId={project.id} activities={activities} submissions={submissions} now={now} selectedWeek={current} values={values}/></Collapsible>
      <Collapsible title="Completion breakdown" summary={behind}><section className="nbc-execution">{seg}{breakdown(5)}</section></Collapsible>
    </div> : <>
      <Trend summaries={summaries} today={today} plan={plan} selectedWeek={current}/>
      <div className="nbc-progress-panels"><HandlerTable projectId={project.id} activities={activities} submissions={submissions} now={now} selectedWeek={current} values={values}/>
      <section className="nbc-execution"><div className="row-between"><div><h2>Completion breakdown</h2><p className="small muted">Furthest behind first. Select a row to open its activities.</p></div>{seg}</div>
        {breakdown()}
      </section></div>
    </>}
  </div>
}
