import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronRight, Copy, Plus, X } from '@/components/icons'
import { percent } from '@/nbc/format'
import { planDate } from '@/nbc/plan'
import { weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import {
  buildSlidePreview,
  calcContractualDates,
  calcManpower,
  calcOverall,
  formatPctInput,
  parseSitePercent,
  previousWeekOf,
} from './calc'
import { SiteSCurve } from './SiteSCurve'
import type { SiteInfo, SiteTracker, SiteWeek, SiteWeekPatch } from './types'

const pts = (n: number) => `${Math.abs(n * 100).toFixed(2)} pts`

function BulletEditor({
  title,
  items,
  maxItems = 6,
  placeholder,
  extraAction,
  onSave,
}: {
  title: string
  items: readonly string[]
  maxItems?: number
  placeholder: string
  extraAction?: React.ReactNode
  onSave: (next: string[]) => void
}) {
  const [draft, setDraft] = useState<string[]>(() => [...items])
  useEffect(() => {
    setDraft([...items])
  }, [items])

  function commit(next: string[]) {
    const cleaned = next.map((s) => s.trim()).filter(Boolean)
    if (cleaned.length === items.length && cleaned.every((v, i) => v === items[i])) return
    onSave(cleaned)
  }

  function setItem(index: number, value: string) {
    setDraft((prev) => prev.map((v, i) => (i === index ? value : v)))
  }

  function removeItem(index: number) {
    const next = draft.filter((_, i) => i !== index)
    setDraft(next)
    commit(next)
  }

  function addItem() {
    if (draft.length >= maxItems) return
    setDraft((prev) => [...prev, ''])
  }

  return (
    <div className="site-bullet-col">
      <div className="site-bullet-col-head">
        <h3>{title}</h3>
        {extraAction}
      </div>
      <div className="site-bullet-list">
        {draft.map((val, idx) => (
          <div className="site-bullet-row" key={idx}>
            <span className="site-bullet-dot" aria-hidden="true">•</span>
            <input
              className="site-bullet-input"
              type="text"
              aria-label={`${title} item ${idx + 1}`}
              placeholder={placeholder}
              value={val}
              onChange={(e) => setItem(idx, e.target.value)}
              onBlur={() => commit(draft)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commit(draft)
                  if (idx === draft.length - 1 && draft.length < maxItems && val.trim()) addItem()
                }
              }}
            />
            <button
              type="button"
              className="site-bullet-remove"
              aria-label={`Remove ${title} item ${idx + 1}`}
              onClick={() => removeItem(idx)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
        {draft.length === 0 && (
          <p className="small muted" style={{ margin: '2px 0' }}>No items entered yet.</p>
        )}
      </div>
      {draft.length < maxItems && (
        <button type="button" className="site-add-bullet" onClick={addItem}>
          <Plus size={13} aria-hidden="true" />
          Add item ({draft.length}/{maxItems})
        </button>
      )}
    </div>
  )
}

function StagePctInput({
  label,
  value,
  placeholder,
  onSave,
}: {
  label: string
  value: number | null
  placeholder: string
  onSave: (next: number | null) => void
}) {
  const [text, setText] = useState(() => formatPctInput(value))
  useEffect(() => {
    setText(formatPctInput(value))
  }, [value])

  function commit() {
    const parsed = parseSitePercent(text)
    if (parsed.error && parsed.value === null) {
      setText(formatPctInput(value))
      return
    }
    if (parsed.value === value || (parsed.value !== null && value !== null && Math.abs(parsed.value - value) < 1e-6)) {
      setText(formatPctInput(value))
      return
    }
    onSave(parsed.value)
  }

  return (
    <input
      className="site-stage-inline-input"
      type="text"
      inputMode="decimal"
      aria-label={label}
      placeholder={placeholder}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setText(formatPctInput(value))
          ;(e.currentTarget as HTMLInputElement).blur()
        }
      }}
    />
  )
}

export function SiteOverview({
  projectId,
  tracker,
  weeks,
  week,
  onSelectWeek,
  onUpdateInfo,
  onSaveWeek,
}: {
  projectId: string
  tracker: SiteTracker
  weeks: readonly SiteWeek[]
  week: SiteWeek
  onSelectWeek: (weekStart: string) => void
  onUpdateInfo: (patch: Partial<SiteInfo>) => Promise<void>
  onSaveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])
  const calc = useMemo(() => calcOverall(tracker.structure, tracker.info, week, prevWeek), [tracker, week, prevWeek])
  const dates = useMemo(() => calcContractualDates(tracker.info, week.weekStart), [tracker.info, week.weekStart])
  const mp = useMemo(() => calcManpower(week.manpower, week.weekStart), [week.manpower, week.weekStart])
  const slideLines = useMemo(() => buildSlidePreview(week.keyWorks, week.nextWeekPlan), [week.keyWorks, week.nextWeekPlan])

  const [copied, setCopied] = useState(false)
  const [infoDraft, setInfoDraft] = useState<SiteInfo>(tracker.info)
  const [reportNoDraft, setReportNoDraft] = useState(week.reportNo)

  useEffect(() => {
    setInfoDraft(tracker.info)
  }, [tracker.info])

  useEffect(() => {
    setReportNoDraft(week.reportNo)
  }, [week.reportNo])

  function commitInfoField<K extends keyof SiteInfo>(key: K) {
    const val = infoDraft[key]
    if (val === tracker.info[key]) return
    void onUpdateInfo({ [key]: val })
  }

  function commitReportNo() {
    const clean = reportNoDraft.trim()
    if (!clean || clean === week.reportNo) {
      setReportNoDraft(week.reportNo)
      return
    }
    void onSaveWeek(week.weekStart, { reportNo: clean })
  }

  async function copySlidePreview() {
    const text = slideLines.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      useWorkspaceUI.getState().notify('Slide 2 summary copied')
      setTimeout(() => setCopied(false), 1800)
    } catch {
      useWorkspaceUI.getState().notify('Could not copy to clipboard')
    }
  }

  const variance = week.plannedPct !== null ? calc.overall - week.plannedPct : null

  return (
    <div className="nbc-overview site-view">
      {/* Compact 4-tile Apple KPI strip (matches D-126) */}
      <section className="nbc-kpis" aria-label="Executive summary snapshot">
        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Actual progress</span>
          <strong className="nbc-kpi-value">{percent(calc.overall)}</strong>
          <span className="nbc-kpi-note small muted">
            {prevWeek
              ? `${calc.delta >= 0 ? '+' : '−'}${pts(calc.delta)} this week · Prev ${percent(calc.overallPrev)}`
              : `${calc.completedLeaves} of ${calc.totalLeaves} activities complete`}
          </span>
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Versus plan</span>
          {variance === null || week.plannedPct === null ? (
            <>
              <strong className="nbc-kpi-value">No baseline</strong>
              <span className="nbc-kpi-note small muted">Planned progress TBC</span>
            </>
          ) : (
            <>
              <strong className="nbc-kpi-value" data-tone={variance < -0.04 ? 'bad' : variance < -0.01 ? 'warn' : 'ok'}>
                {percent(Math.abs(variance))} {variance < 0 ? 'behind' : 'ahead'}
              </strong>
              <span className="nbc-kpi-note small muted">Plan: {percent(week.plannedPct)}</span>
            </>
          )}
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Elapsed duration</span>
          <strong className="nbc-kpi-value">
            {dates.elapsedDuration !== null ? `${dates.elapsedDuration} days` : 'TBC'}
          </strong>
          <span className="nbc-kpi-note small muted">
            {dates.projectDuration !== null && dates.elapsedPct !== null
              ? `${dates.remainingDuration}d left · ${percent(dates.elapsedPct)} elapsed`
              : dates.commenceDate
                ? `Started ${planDate(dates.commenceDate)} · End TBC`
                : 'Contract dates TBC'}
          </span>
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Manpower ({week.reportNo || `WK-${week.weekNo}`})</span>
          <strong className="nbc-kpi-value">{mp.totalManDays} man-days</strong>
          <span className="nbc-kpi-note small muted">
            Avg {mp.averageDaily.toFixed(1)}/day · Peak {mp.peak.count}
          </span>
        </div>
      </section>

      {/* S-Curve & Weekly Record (S-CURVE yellow sheet) */}
      <SiteSCurve
        weeks={weeks}
        selectedWeekStart={week.weekStart}
        onSelectWeek={onSelectWeek}
        onSavePlanned={(ws, plannedPct) => void onSaveWeek(ws, { plannedPct })}
      />

      {/* Key Works This Week + Next Week Plan + Slide 2 Link Preview */}
      <section className="site-card" aria-label="Weekly focus and next week plan">
        <div className="site-card-head">
          <div>
            <h2>Key works & next week plan</h2>
            <p>Up to 6 bullet points each for {week.reportNo} ({weekLabel(week.weekStart)}). Updates Slide 2 preview automatically.</p>
          </div>
        </div>
        <div className="site-card-body">
          <div className="site-bullets-grid">
            <BulletEditor
              title="Key works this week"
              items={week.keyWorks}
              placeholder="e.g., Brick wall installation"
              extraAction={
                week.keyWorks.length === 0 && prevWeek && prevWeek.nextWeekPlan.length > 0 ? (
                  <button
                    type="button"
                    className="site-add-bullet"
                    onClick={() => void onSaveWeek(week.weekStart, { keyWorks: [...prevWeek.nextWeekPlan] })}
                  >
                    Pull from {prevWeek.reportNo} plan
                  </button>
                ) : null
              }
              onSave={(keyWorks) => void onSaveWeek(week.weekStart, { keyWorks })}
            />
            <BulletEditor
              title="Next week plan"
              items={week.nextWeekPlan}
              placeholder="e.g., Running lighting, socket conduit"
              onSave={(nextWeekPlan) => void onSaveWeek(week.weekStart, { nextWeekPlan })}
            />
          </div>

          <div className="site-slide-preview">
            <div className="site-slide-preview-head">
              <span>Slide 2 Link Preview (Auto)</span>
              <button type="button" className="btn-secondary" onClick={() => void copySlidePreview()}>
                {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copied ? 'Copied' : 'Copy text'}
              </button>
            </div>
            <ul className="site-slide-lines">
              {slideLines.map((line, i) => (
                <li key={i} data-heading={!line.startsWith('•')}>
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Two-column lower section: Floor & Stage Breakdown + Project / Report Info */}
      <div className="site-grid-2">
        <section className="site-card" aria-label="Floor and stage breakdown">
          <div className="site-card-head">
            <div>
              <h2>Overall site progress by floor</h2>
              <p>Weighted 5% Design · 90% Construction · 5% Handover. Select any floor to edit activities.</p>
            </div>
          </div>
          <div className="site-card-body">
            <div className="site-stage-strip">
              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Design Stage</span>
                  <span>{Math.round((tracker.info.stageWeights?.design ?? 0.05) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{week.designPct !== null ? percent(week.designPct) : 'TBC'}</span>
                  <StagePctInput
                    label="Design stage %"
                    value={week.designPct}
                    placeholder="TBC"
                    onSave={(designPct) => void onSaveWeek(week.weekStart, { designPct })}
                  />
                </div>
              </div>

              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Construction Stage</span>
                  <span>{Math.round((tracker.info.stageWeights?.construction ?? 0.9) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.construction)}</span>
                  <span className="small muted">Auto</span>
                </div>
              </div>

              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Handover Stage</span>
                  <span>{Math.round((tracker.info.stageWeights?.handover ?? 0.05) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.handover)}</span>
                  <StagePctInput
                    label="Handover stage %"
                    value={week.handoverPct}
                    placeholder="0"
                    onSave={(handoverPct) => void onSaveWeek(week.weekStart, { handoverPct })}
                  />
                </div>
              </div>
            </div>

            <ul className="site-floor-list">
              {calc.floors.map((fl) => (
                <li key={fl.id}>
                  <Link to={`/projects-progress/${projectId}/activities?floor=${fl.id}`}>
                    <div className="nbc-breakdown-label">
                      <span className="nbc-breakdown-name">{fl.sheetName}</span>
                      <span className="nbc-breakdown-end">
                        <strong className="nbc-progress-value">{percent(fl.curr)}</strong>
                        <ChevronRight size={14} className="nbc-breakdown-chevron" aria-hidden="true" />
                      </span>
                    </div>
                    <progress max={1} value={Math.min(1, Math.max(0, fl.curr))} aria-label={`${fl.sheetName} progress`} />
                    <span className="nbc-progress-note">
                      {fl.leafCount} activities · Weight share {fl.activityWeight}/169
                      {Math.abs(fl.delta) > 1e-6 ? ` · ${fl.delta > 0 ? '+' : ''}${percent(fl.delta)} this week` : ''}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Executive Summary Tables 1, 2, 4 (editable inline) */}
        <section className="site-card" aria-label="Project and report information">
          <div className="site-card-head">
            <div>
              <h2>Executive summary details</h2>
              <p>Project metadata, contractual dates, and weekly report sign-off. Changes save automatically.</p>
            </div>
          </div>
          <div className="site-card-body">
            <div className="site-info-grid">
              <div className="site-info-field" data-span="2">
                <label htmlFor="site-info-title">Project Title</label>
                <input
                  id="site-info-title"
                  value={infoDraft.projectTitle}
                  onChange={(e) => setInfoDraft({ ...infoDraft, projectTitle: e.target.value })}
                  onBlur={() => commitInfoField('projectTitle')}
                />
              </div>

              <div className="site-info-field" data-span="2">
                <label htmlFor="site-info-location">Location</label>
                <input
                  id="site-info-location"
                  value={infoDraft.location}
                  onChange={(e) => setInfoDraft({ ...infoDraft, location: e.target.value })}
                  onBlur={() => commitInfoField('location')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-architect">Architect / ID Designer</label>
                <input
                  id="site-info-architect"
                  value={infoDraft.architect}
                  onChange={(e) => setInfoDraft({ ...infoDraft, architect: e.target.value })}
                  onBlur={() => commitInfoField('architect')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-contractor">Main Contractor</label>
                <input
                  id="site-info-contractor"
                  value={infoDraft.contractor}
                  onChange={(e) => setInfoDraft({ ...infoDraft, contractor: e.target.value })}
                  onBlur={() => commitInfoField('contractor')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-scope">Scope of Works</label>
                <input
                  id="site-info-scope"
                  value={infoDraft.scope}
                  onChange={(e) => setInfoDraft({ ...infoDraft, scope: e.target.value })}
                  onBlur={() => commitInfoField('scope')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-areas">Work Areas</label>
                <input
                  id="site-info-areas"
                  value={infoDraft.workAreas}
                  onChange={(e) => setInfoDraft({ ...infoDraft, workAreas: e.target.value })}
                  onBlur={() => commitInfoField('workAreas')}
                />
              </div>

              <div className="site-info-divider">Contractual construction dates</div>

              <div className="site-info-field">
                <label htmlFor="site-info-start">Commence Date</label>
                <input
                  id="site-info-start"
                  type="date"
                  value={infoDraft.commenceDate}
                  onChange={(e) => {
                    const next = e.target.value
                    setInfoDraft({ ...infoDraft, commenceDate: next })
                    void onUpdateInfo({ commenceDate: next })
                  }}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-end">Completion Date (blank = TBC)</label>
                <input
                  id="site-info-end"
                  type="date"
                  value={infoDraft.completionDate}
                  onChange={(e) => {
                    const next = e.target.value
                    setInfoDraft({ ...infoDraft, completionDate: next })
                    void onUpdateInfo({ completionDate: next })
                  }}
                />
              </div>

              <div className="site-dates-metrics">
                <span>Duration: <strong>{dates.projectDuration !== null ? `${dates.projectDuration}d` : 'TBC'}</strong></span>
                <span>Elapsed: <strong>{dates.elapsedDuration !== null ? `${dates.elapsedDuration}d` : 'TBC'}</strong></span>
                <span>Remaining: <strong>{dates.remainingDuration !== null ? `${dates.remainingDuration}d` : 'TBC'}</strong></span>
                <span>% Elapsed: <strong>{dates.elapsedPct !== null ? percent(dates.elapsedPct) : 'TBC'}</strong></span>
              </div>

              <div className="site-info-divider">Report information</div>

              <div className="site-info-field">
                <label htmlFor="site-report-no">Report No. ({weekLabel(week.weekStart)})</label>
                <input
                  id="site-report-no"
                  value={reportNoDraft}
                  onChange={(e) => setReportNoDraft(e.target.value)}
                  onBlur={commitReportNo}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur() }}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-prepared">Prepared by</label>
                <input
                  id="site-info-prepared"
                  value={infoDraft.preparedBy}
                  onChange={(e) => setInfoDraft({ ...infoDraft, preparedBy: e.target.value })}
                  onBlur={() => commitInfoField('preparedBy')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-checked">Checked by</label>
                <input
                  id="site-info-checked"
                  value={infoDraft.checkedBy}
                  onChange={(e) => setInfoDraft({ ...infoDraft, checkedBy: e.target.value })}
                  onBlur={() => commitInfoField('checkedBy')}
                />
              </div>

              <div className="site-info-field">
                <label htmlFor="site-info-approved">Approved by</label>
                <input
                  id="site-info-approved"
                  value={infoDraft.approvedBy}
                  onChange={(e) => setInfoDraft({ ...infoDraft, approvedBy: e.target.value })}
                  onBlur={() => commitInfoField('approvedBy')}
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
