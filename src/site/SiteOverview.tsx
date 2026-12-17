import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronRight, Copy, Pencil, Plus, X } from '@/components/icons'
import { percent } from '@/nbc/format'
import { planDate } from '@/nbc/plan'
import { weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import {
  buildSlidePreview,
  calcContractualDates,
  calcManpower,
  calcOverall,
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
        {extraAction ?? <span className="site-bullet-count">{draft.length}/{maxItems}</span>}
      </div>
      <div className="site-bullet-list">
        {draft.map((val, idx) => (
          <div className="site-bullet-row" key={idx}>
            <span className="site-bullet-dot" aria-hidden="true" />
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
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        ))}
        {draft.length === 0 && (
          <p className="site-bullet-empty">No items entered yet.</p>
        )}
        {draft.length < maxItems && (
          <button type="button" className="site-bullet-add-row" onClick={addItem}>
            <Plus size={14} aria-hidden="true" />
            <span>Add item</span>
          </button>
        )}
      </div>
    </div>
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
  const [editingInfo, setEditingInfo] = useState(false)
  const [infoDraft, setInfoDraft] = useState<SiteInfo>(tracker.info)

  useEffect(() => {
    setInfoDraft(tracker.info)
  }, [tracker.info])

  const autoReportNo = `WK-${String(week.weekNo).padStart(2, '0')}`

  function commitInfoField<K extends keyof SiteInfo>(key: K) {
    const val = infoDraft[key]
    if (val === tracker.info[key]) return
    void onUpdateInfo({ [key]: val })
  }

  function finishEditingInfo() {
    const patch: Partial<SiteInfo> = {}
    const keys: (keyof SiteInfo)[] = [
      'projectTitle', 'location', 'architect', 'contractor', 'scope', 'workAreas',
      'commenceDate', 'completionDate', 'preparedBy', 'checkedBy', 'approvedBy',
    ]
    for (const k of keys) {
      if (infoDraft[k] !== tracker.info[k]) {
        (patch as Record<string, unknown>)[k] = infoDraft[k]
      }
    }
    if (Object.keys(patch).length > 0) void onUpdateInfo(patch)
    setEditingInfo(false)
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
          <span className="nbc-kpi-label">Manpower ({week.reportNo || autoReportNo})</span>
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
                    className="site-pull-link"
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
              <span>Slide 2 Link Preview</span>
              <button
                type="button"
                className="site-pill-btn"
                data-size="sm"
                data-tone={copied ? 'copied' : undefined}
                onClick={() => void copySlidePreview()}
              >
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
              <p>Weighted 5% Design · 90% Construction · 5% Handover. Select any stage or floor to edit activities.</p>
            </div>
          </div>
          <div className="site-card-body">
            <div className="site-stage-strip">
              <Link className="site-stage-pill site-stage-link" to={`/projects-progress/${projectId}/activities?floor=design`}>
                <div className="site-stage-pill-top">
                  <span>Design Stage</span>
                  <span className="site-stage-weight">{Math.round((tracker.info.stageWeights?.design ?? 0.05) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{calc.design !== null ? percent(calc.design) : 'TBC'}</span>
                  <ChevronRight size={15} className="site-stage-chevron" aria-hidden="true" />
                </div>
              </Link>

              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Construction</span>
                  <span className="site-stage-weight">{Math.round((tracker.info.stageWeights?.construction ?? 0.9) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.construction)}</span>
                  <span className="site-stage-auto">Auto</span>
                </div>
              </div>

              <Link className="site-stage-pill site-stage-link" to={`/projects-progress/${projectId}/activities?floor=handover`}>
                <div className="site-stage-pill-top">
                  <span>Handover Stage</span>
                  <span className="site-stage-weight">{Math.round((tracker.info.stageWeights?.handover ?? 0.05) * 100)}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.handover)}</span>
                  <ChevronRight size={15} className="site-stage-chevron" aria-hidden="true" />
                </div>
              </Link>
            </div>

            <ul className="site-floor-list">
              {calc.floors.filter((fl) => !fl.stage).map((fl) => (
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
                    <span className="site-floor-note">
                      <span>{fl.leafCount} activities · Share {fl.activityWeight}/169</span>
                      {Math.abs(fl.delta) > 1e-6 && (
                        <span className="site-delta-pill" data-sign={fl.delta > 0 ? 'up' : 'down'}>
                          {fl.delta > 0 ? '+' : ''}{percent(fl.delta)} this week
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Executive Summary Tables 1, 2, 4 — Apple inset-grouped settings style */}
        <section className="site-card" aria-label="Project and report information">
          <div className="site-card-head">
            <div>
              <h2>Executive summary details</h2>
              <p>Fixed project details and sign-off. Report No. updates automatically from the selected week.</p>
            </div>
            <button
              type="button"
              className="site-pill-btn"
              data-tone={editingInfo ? 'primary' : undefined}
              onClick={() => (editingInfo ? finishEditingInfo() : setEditingInfo(true))}
            >
              {editingInfo ? <Check size={13} aria-hidden="true" /> : <Pencil size={13} aria-hidden="true" />}
              {editingInfo ? 'Done' : 'Edit'}
            </button>
          </div>
          <div className="site-card-body">
            {editingInfo ? (
              <div className="site-info-groups">
                <div className="site-info-section">
                  <h3 className="site-group-label">Project</h3>
                  <div className="site-inset-group">
                    <div className="site-edit-row">
                      <label htmlFor="site-info-title">Project Title</label>
                      <input
                        id="site-info-title"
                        value={infoDraft.projectTitle}
                        onChange={(e) => setInfoDraft({ ...infoDraft, projectTitle: e.target.value })}
                        onBlur={() => commitInfoField('projectTitle')}
                      />
                    </div>
                    <div className="site-edit-row">
                      <label htmlFor="site-info-location">Location</label>
                      <input
                        id="site-info-location"
                        value={infoDraft.location}
                        onChange={(e) => setInfoDraft({ ...infoDraft, location: e.target.value })}
                        onBlur={() => commitInfoField('location')}
                      />
                    </div>
                    <div className="site-edit-pair">
                      <div className="site-edit-row">
                        <label htmlFor="site-info-architect">Architect / ID Designer</label>
                        <input
                          id="site-info-architect"
                          value={infoDraft.architect}
                          onChange={(e) => setInfoDraft({ ...infoDraft, architect: e.target.value })}
                          onBlur={() => commitInfoField('architect')}
                        />
                      </div>
                      <div className="site-edit-row">
                        <label htmlFor="site-info-contractor">Main Contractor</label>
                        <input
                          id="site-info-contractor"
                          value={infoDraft.contractor}
                          onChange={(e) => setInfoDraft({ ...infoDraft, contractor: e.target.value })}
                          onBlur={() => commitInfoField('contractor')}
                        />
                      </div>
                    </div>
                    <div className="site-edit-row">
                      <label htmlFor="site-info-scope">Scope of Works</label>
                      <input
                        id="site-info-scope"
                        value={infoDraft.scope}
                        onChange={(e) => setInfoDraft({ ...infoDraft, scope: e.target.value })}
                        onBlur={() => commitInfoField('scope')}
                      />
                    </div>
                    <div className="site-edit-row">
                      <label htmlFor="site-info-areas">Work Areas</label>
                      <input
                        id="site-info-areas"
                        value={infoDraft.workAreas}
                        onChange={(e) => setInfoDraft({ ...infoDraft, workAreas: e.target.value })}
                        onBlur={() => commitInfoField('workAreas')}
                      />
                    </div>
                  </div>
                </div>

                <div className="site-info-section">
                  <h3 className="site-group-label">Contractual construction dates</h3>
                  <div className="site-inset-group">
                    <div className="site-edit-pair">
                      <div className="site-edit-row">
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
                      <div className="site-edit-row">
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
                    </div>
                  </div>
                  <div className="site-dates-metrics">
                    <div className="site-dates-metric">
                      <span>Duration</span>
                      <strong>{dates.projectDuration !== null ? `${dates.projectDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>Elapsed</span>
                      <strong>{dates.elapsedDuration !== null ? `${dates.elapsedDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>Remaining</span>
                      <strong>{dates.remainingDuration !== null ? `${dates.remainingDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>% Elapsed</span>
                      <strong>{dates.elapsedPct !== null ? percent(dates.elapsedPct) : 'TBC'}</strong>
                    </div>
                  </div>
                </div>

                <div className="site-info-section">
                  <h3 className="site-group-label">Report information</h3>
                  <div className="site-inset-group">
                    <div className="site-edit-pair">
                      <div className="site-edit-row">
                        <span className="site-edit-static-label">Report No. (Auto)</span>
                        <div className="site-edit-auto">
                          <span className="site-report-pill">{autoReportNo}</span>
                          <span>{weekLabel(week.weekStart)}</span>
                        </div>
                      </div>
                      <div className="site-edit-row">
                        <label htmlFor="site-info-prepared">Prepared by</label>
                        <input
                          id="site-info-prepared"
                          value={infoDraft.preparedBy}
                          onChange={(e) => setInfoDraft({ ...infoDraft, preparedBy: e.target.value })}
                          onBlur={() => commitInfoField('preparedBy')}
                        />
                      </div>
                    </div>
                    <div className="site-edit-pair">
                      <div className="site-edit-row">
                        <label htmlFor="site-info-checked">Checked by</label>
                        <input
                          id="site-info-checked"
                          value={infoDraft.checkedBy}
                          onChange={(e) => setInfoDraft({ ...infoDraft, checkedBy: e.target.value })}
                          onBlur={() => commitInfoField('checkedBy')}
                        />
                      </div>
                      <div className="site-edit-row">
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
                </div>
              </div>
            ) : (
              <div className="site-info-groups">
                <div className="site-info-section">
                  <h3 className="site-group-label">Project</h3>
                  <dl className="site-kv-list">
                    <div className="site-kv-row" data-stack="true">
                      <dt>Project Title</dt>
                      <dd>{tracker.info.projectTitle || '—'}</dd>
                    </div>
                    <div className="site-kv-row" data-stack="true">
                      <dt>Location</dt>
                      <dd>{tracker.info.location || '—'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Architect / ID</dt>
                      <dd>{tracker.info.architect || '—'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Main Contractor</dt>
                      <dd>{tracker.info.contractor || '—'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Scope of Works</dt>
                      <dd>{tracker.info.scope || '—'}</dd>
                    </div>
                    <div className="site-kv-row" data-stack="true">
                      <dt>Work Areas</dt>
                      <dd>{tracker.info.workAreas || '—'}</dd>
                    </div>
                  </dl>
                </div>

                <div className="site-info-section">
                  <h3 className="site-group-label">Contractual construction dates</h3>
                  <dl className="site-kv-list">
                    <div className="site-kv-row">
                      <dt>Commence Date</dt>
                      <dd>{dates.commenceDate ? planDate(dates.commenceDate) : 'TBC'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Completion Date</dt>
                      <dd>{dates.completionDate ? planDate(dates.completionDate) : 'TBC'}</dd>
                    </div>
                  </dl>
                  <div className="site-dates-metrics">
                    <div className="site-dates-metric">
                      <span>Duration</span>
                      <strong>{dates.projectDuration !== null ? `${dates.projectDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>Elapsed</span>
                      <strong>{dates.elapsedDuration !== null ? `${dates.elapsedDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>Remaining</span>
                      <strong>{dates.remainingDuration !== null ? `${dates.remainingDuration}d` : 'TBC'}</strong>
                    </div>
                    <div className="site-dates-metric">
                      <span>% Elapsed</span>
                      <strong>{dates.elapsedPct !== null ? percent(dates.elapsedPct) : 'TBC'}</strong>
                    </div>
                  </div>
                </div>

                <div className="site-info-section">
                  <h3 className="site-group-label">Report information</h3>
                  <dl className="site-kv-list">
                    <div className="site-kv-row">
                      <dt>Report No. (Auto)</dt>
                      <dd>
                        <span className="site-kv-report">
                          <span className="site-report-pill">{autoReportNo}</span>
                          <span className="small muted">{weekLabel(week.weekStart)}</span>
                        </span>
                      </dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Prepared by</dt>
                      <dd>{tracker.info.preparedBy || '—'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Checked by</dt>
                      <dd>{tracker.info.checkedBy || '—'}</dd>
                    </div>
                    <div className="site-kv-row">
                      <dt>Approved by</dt>
                      <dd>{tracker.info.approvedBy || '—'}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
