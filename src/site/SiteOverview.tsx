import './siteOverviewUi.css'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, ChevronRight, Copy, Pencil, Plus, SquarePen, X } from '@/components/icons'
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
const DAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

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
  const [searchParams] = useSearchParams()
  const weekParam = searchParams.get('week')
  const weekSuffix = weekParam ? `&week=${encodeURIComponent(weekParam)}` : ''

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

  // Stored weekly actuals win over the activity roll-up, so the hero agrees with the S-curve and Weekly Record.
  const overall = week.actualPct ?? calc.overall
  const overallPrev = calc.overallPrev
  const delta = overall - overallPrev
  const variance = week.plannedPct !== null ? overall - week.plannedPct : null
  const varianceTone = variance === null ? undefined : variance < -0.04 ? 'bad' : variance < -0.01 ? 'warn' : 'ok'
  const varianceStatus = variance === null ? null : variance < -0.04 ? 'Behind schedule' : variance < -0.01 ? 'Slightly behind' : 'On track'
  const overallClamped = clamp01(overall)
  const overallText = percent(overall)
  const overallComplete = overallClamped >= 1 - 1e-9
  const plannedClamped = week.plannedPct !== null ? clamp01(week.plannedPct) : null
  const elapsedClamped = dates.elapsedPct !== null ? clamp01(dates.elapsedPct) : null
  const maxDailyManpower = Math.max(1, ...mp.dailyTotals)
  const deltaSign = delta > 1e-6 ? 'up' : delta < -1e-6 ? 'down' : 'flat'
  const designWeightPct = Math.round((tracker.info.stageWeights?.design ?? 0.05) * 100)
  const constructionWeightPct = Math.round((tracker.info.stageWeights?.construction ?? 0.9) * 100)
  const handoverWeightPct = Math.round((tracker.info.stageWeights?.handover ?? 0.05) * 100)
  const constructionFloors = useMemo(() => calc.floors.filter((fl) => !fl.stage), [calc.floors])
  const totalFloorWeight = useMemo(
    () => constructionFloors.reduce((sum, fl) => sum + fl.activityWeight, 0) || 169,
    [constructionFloors],
  )
  const reportLabel = week.reportNo || autoReportNo

  return (
    <div className="nbc-overview site-view site-ov">
      {/* Hero progress card + 3 secondary KPI tiles */}
      <section className="site-ov-summary" aria-label="Executive summary snapshot">
        <div className="site-ov-hero">
          <div
            className="site-ov-ring"
            data-complete={overallComplete ? 'true' : undefined}
            style={{ '--ov-pct': `${(overallClamped * 100).toFixed(2)}%` } as CSSProperties}
          >
            <div className="site-ov-ring-inner">
              <strong
                className="site-ov-ring-value"
                data-long={overallText.length >= 7 ? 'true' : undefined}
              >
                {overallText}
              </strong>
              <span className="site-ov-ring-caption">Overall</span>
            </div>
          </div>

          <div className="site-ov-hero-body">
            <div className="site-ov-hero-head">
              <span className="site-ov-hero-title">Actual progress</span>
              <span className="site-ov-hero-period">
                {reportLabel} · {weekLabel(week.weekStart)}
              </span>
            </div>

            <div className="site-ov-hero-delta-row">
              {prevWeek ? (
                <>
                  <span className="site-ov-delta-badge" data-sign={deltaSign}>
                    {delta >= 0 ? '+' : '−'}{pts(delta)} this week
                  </span>
                  <span className="site-ov-hero-meta">
                    Prev {percent(overallPrev)} · {calc.completedLeaves} of {calc.totalLeaves} activities complete
                  </span>
                </>
              ) : (
                <span className="site-ov-hero-meta">
                  {calc.completedLeaves} of {calc.totalLeaves} activities complete
                </span>
              )}
            </div>

            <div className="site-ov-avp">
              <div className="site-ov-avp-head">
                <span className="site-ov-avp-label">Actual vs plan</span>
                {week.plannedPct !== null ? (
                  <span className="site-ov-avp-plan">
                    <span className="site-ov-avp-tick-swatch" aria-hidden="true" />
                    Plan {percent(week.plannedPct)}
                  </span>
                ) : (
                  <span className="site-ov-avp-plan" data-tbc="true">
                    No plan baseline
                  </span>
                )}
              </div>
              <div
                className="site-ov-avp-track"
                role="img"
                aria-label={`Actual progress ${overallText}${week.plannedPct !== null ? ` versus planned ${percent(week.plannedPct)}` : ', no planned baseline set'}`}
              >
                <div
                  className="site-ov-avp-fill"
                  data-complete={overallComplete ? 'true' : undefined}
                  style={{
                    width: `${(overallClamped * 100).toFixed(2)}%`,
                    minWidth: overallClamped > 0 ? '4px' : undefined,
                  }}
                />
                {plannedClamped !== null && (
                  <span
                    className="site-ov-avp-tick"
                    style={{ '--ov-plan-pct': `${(plannedClamped * 100).toFixed(2)}%` } as CSSProperties}
                    title={`Planned: ${percent(week.plannedPct!)}`}
                    aria-hidden="true"
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="site-ov-tiles">
          <div className="site-ov-tile">
            <div className="site-ov-tile-head">
              <span className="site-ov-tile-label">Versus plan</span>
              {varianceStatus && (
                <span className="site-ov-status-pill" data-tone={varianceTone}>
                  {varianceStatus}
                </span>
              )}
            </div>
            {variance === null || week.plannedPct === null ? (
              <>
                <strong className="site-ov-tile-value">No baseline</strong>
                <div className="site-ov-plan-hint">Enter planned % in Weekly Record once approved.</div>
                <span className="site-ov-tile-note">Planned progress TBC</span>
              </>
            ) : (
              <>
                <strong className="site-ov-tile-value" data-tone={varianceTone}>
                  {percent(Math.abs(variance))} {variance < 0 ? 'behind' : 'ahead'}
                </strong>
                <span className="site-ov-tile-note">Plan: {percent(week.plannedPct)}</span>
              </>
            )}
          </div>

          <div className="site-ov-tile">
            <div className="site-ov-tile-head">
              <span className="site-ov-tile-label">Elapsed duration</span>
            </div>
            <strong className="site-ov-tile-value">
              {dates.elapsedDuration !== null ? `${dates.elapsedDuration} days` : 'TBC'}
            </strong>
            <div
              className="site-ov-tw"
              role="img"
              aria-label={`Time elapsed ${dates.elapsedPct !== null ? percent(dates.elapsedPct) : 'TBC'} versus work complete ${overallText}`}
            >
              <div className="site-ov-tw-row">
                <span className="site-ov-tw-key">Time</span>
                <div className="site-ov-tw-track">
                  <div
                    className="site-ov-tw-fill"
                    data-kind="time"
                    style={{
                      width: elapsedClamped !== null ? `${(elapsedClamped * 100).toFixed(2)}%` : '0%',
                      minWidth: elapsedClamped !== null && elapsedClamped > 0 ? '3px' : undefined,
                    }}
                  />
                </div>
                <span className="site-ov-tw-val" data-tbc={dates.elapsedPct === null ? 'true' : undefined}>
                  {dates.elapsedPct !== null ? percent(dates.elapsedPct) : 'TBC'}
                </span>
              </div>
              <div className="site-ov-tw-row">
                <span className="site-ov-tw-key">Work</span>
                <div className="site-ov-tw-track">
                  <div
                    className="site-ov-tw-fill"
                    data-kind="work"
                    data-complete={overallComplete ? 'true' : undefined}
                    style={{
                      width: `${(overallClamped * 100).toFixed(2)}%`,
                      minWidth: overallClamped > 0 ? '3px' : undefined,
                    }}
                  />
                </div>
                <span className="site-ov-tw-val">{overallText}</span>
              </div>
            </div>
            <span className="site-ov-tile-note">
              {dates.projectDuration !== null && dates.elapsedPct !== null
                ? `${dates.remainingDuration}d left · ${percent(dates.elapsedPct)} elapsed`
                : dates.commenceDate
                  ? `Started ${planDate(dates.commenceDate)} · End TBC`
                  : 'Contract dates TBC'}
            </span>
          </div>

          <div className="site-ov-tile" data-wide-tablet="true">
            <div className="site-ov-tile-head">
              <span className="site-ov-tile-label">Manpower ({reportLabel})</span>
            </div>
            <strong className="site-ov-tile-value">{mp.totalManDays} man-days</strong>
            <div
              className="site-ov-mp-mini"
              role="img"
              aria-label={`Daily manpower Sun to Sat: ${mp.dailyTotals.map((c, i) => `${mp.dayLabels[i]} ${c}`).join(', ')}`}
            >
              {mp.dailyTotals.map((count, i) => {
                const isPeak = count > 0 && count === mp.peak.count
                const isZero = count === 0
                const scale = isZero ? 0.08 : Math.max(0.16, count / maxDailyManpower)
                return (
                  <div
                    className="site-ov-mp-col"
                    key={mp.dates[i] ?? i}
                    title={`${mp.dayLabels[i]}: ${count}`}
                  >
                    <div className="site-ov-mp-track">
                      <span
                        className="site-ov-mp-bar"
                        data-peak={isPeak ? 'true' : undefined}
                        data-zero={isZero ? 'true' : undefined}
                        style={{ transform: `scaleY(${scale.toFixed(3)})` }}
                      />
                    </div>
                    <span className="site-ov-mp-day" data-peak={isPeak ? 'true' : undefined}>
                      {DAY_INITIALS[i]}
                    </span>
                  </div>
                )
              })}
            </div>
            <span className="site-ov-tile-note">
              Avg {mp.averageDaily.toFixed(1)}/day · Peak {mp.peak.count}
            </span>
          </div>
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
              <p>Weighted {designWeightPct}% Design · {constructionWeightPct}% Construction · {handoverWeightPct}% Handover. Select a floor to see its activities.</p>
            </div>
          </div>
          <div className="site-card-body">
            <div className="site-stage-strip">
              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Design Stage</span>
                  <span className="site-stage-weight">{designWeightPct}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{calc.design !== null ? percent(calc.design) : 'TBC'}</span>
                </div>
                <div className="site-ov-stage-bar" aria-hidden="true">
                  <span
                    className="site-ov-stage-bar-fill"
                    data-tbc={calc.design === null ? 'true' : undefined}
                    data-complete={calc.design !== null && calc.design >= 1 - 1e-9 ? 'true' : undefined}
                    style={{ width: calc.design !== null ? `${(clamp01(calc.design) * 100).toFixed(2)}%` : '0%' }}
                  />
                </div>
              </div>

              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Construction</span>
                  <span className="site-stage-weight">{constructionWeightPct}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.construction)}</span>
                  <span className="site-stage-auto">Auto</span>
                </div>
                <div className="site-ov-stage-bar" aria-hidden="true">
                  <span
                    className="site-ov-stage-bar-fill"
                    data-complete={calc.construction >= 1 - 1e-9 ? 'true' : undefined}
                    style={{
                      width: `${(clamp01(calc.construction) * 100).toFixed(2)}%`,
                      minWidth: calc.construction > 0 ? '3px' : undefined,
                    }}
                  />
                </div>
              </div>

              <div className="site-stage-pill">
                <div className="site-stage-pill-top">
                  <span>Handover Stage</span>
                  <span className="site-stage-weight">{handoverWeightPct}%</span>
                </div>
                <div className="site-stage-pill-val">
                  <span>{percent(calc.handover)}</span>
                </div>
                <div className="site-ov-stage-bar" aria-hidden="true">
                  <span
                    className="site-ov-stage-bar-fill"
                    data-complete={calc.handover >= 1 - 1e-9 ? 'true' : undefined}
                    style={{
                      width: `${(clamp01(calc.handover) * 100).toFixed(2)}%`,
                      minWidth: calc.handover > 0 ? '3px' : undefined,
                    }}
                  />
                </div>
              </div>
            </div>

            <ul className="site-floor-list">
              {constructionFloors.map((fl) => {
                const flVal = clamp01(fl.curr)
                const flComplete = flVal >= 1 - 1e-9
                return (
                  <li className="site-ov-floor-row" key={fl.id}>
                    <Link
                      className="site-ov-floor-main"
                      to={`/projects-progress/${projectId}/activities?floor=${fl.id}${weekSuffix}`}
                    >
                      <div className="nbc-breakdown-label">
                        <span className="nbc-breakdown-name">{fl.sheetName}</span>
                        <span className="nbc-breakdown-end">
                          <strong className="nbc-progress-value">{percent(fl.curr)}</strong>
                          <ChevronRight size={14} className="nbc-breakdown-chevron" aria-hidden="true" />
                        </span>
                      </div>
                      <progress
                        max={1}
                        value={flVal}
                        data-complete={flComplete ? 'true' : undefined}
                        aria-label={`${fl.sheetName} progress`}
                      />
                      <span className="site-floor-note">
                        <span>{fl.leafCount} activities · Share {fl.activityWeight}/{totalFloorWeight}</span>
                        {Math.abs(fl.delta) > 1e-6 && (
                          <span className="site-delta-pill" data-sign={fl.delta > 0 ? 'up' : 'down'}>
                            {fl.delta > 0 ? '+' : ''}{percent(fl.delta)} this week
                          </span>
                        )}
                      </span>
                    </Link>
                    <Link
                      className="site-ov-floor-update"
                      to={`/projects-progress/${projectId}/update?floor=${fl.id}${weekSuffix}`}
                      aria-label={`Update ${fl.sheetName}`}
                      title={`Update ${fl.sheetName}`}
                    >
                      <SquarePen size={13} aria-hidden="true" />
                      <span>Update</span>
                    </Link>
                  </li>
                )
              })}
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
                    <div className="site-kv-row" data-stack="true" data-primary="true">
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
