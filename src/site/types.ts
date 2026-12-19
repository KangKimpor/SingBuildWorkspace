export type ManpowerType = 'SB Staff' | 'Direct' | 'MEP' | 'Sub-con'

export interface SiteStageWeights {
  design: number
  construction: number
  handover: number
}

export interface SiteInfo {
  projectTitle: string
  location: string
  architect: string
  contractor: string
  scope: string
  workAreas: string
  commenceDate: string
  completionDate: string
  preparedBy: string
  checkedBy: string
  approvedBy: string
  stageWeights: SiteStageWeights
}

export interface SiteActivity {
  id: string
  name: string
  excelRow: number
}

export interface SiteSubgroup {
  id: string
  name: string
  excelRow: number
  activities: SiteActivity[]
}

export interface SiteCategory {
  id: string
  name: string
  weight: number
  excelRow: number
  /** When set, this category rolls up into the Overall Design or Handover stage instead of the floor's Construction total. */
  stage?: 'design' | 'handover'
  subgroups: SiteSubgroup[]
  activities: SiteActivity[]
}

export interface SiteFloor {
  id: string
  sheetName: string
  shortLabel: string
  activityWeight: number
  summaryRow: number
  /** Dedicated stage sheet (Design Stage / Handover Stage) instead of a Construction Stage floor. */
  stage?: 'design' | 'handover'
  categories: SiteCategory[]
}

export interface SiteStructure {
  floors: SiteFloor[]
}

export type ManpowerDays = [
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
]

export interface ManpowerRow {
  id: string
  trade: string
  type: ManpowerType | string
  /** Per-day headcount. `null` = N/A (no report yet); `0` = reported zero. */
  days: ManpowerDays
  remark: string
  excelRow?: number
}

export interface SiteTracker {
  projectId: string
  info: SiteInfo
  structure: SiteStructure
  updatedAt: string
  updatedBy: string | null
}

export interface SiteWeek {
  projectId: string
  weekStart: string
  weekNo: number
  reportNo: string
  /** Sparse map of activityId -> progress in [0, 1]. Omitted keys correspond to blank cells in Excel. */
  progress: Record<string, number>
  manpower: ManpowerRow[]
  keyWorks: string[]
  nextWeekPlan: string[]
  plannedPct: number | null
  actualPct: number | null
  designPct: number | null
  handoverPct: number | null
  confirmedAt?: string | null
  confirmedBy?: string | null
  confirmNote?: string
  updatedAt: string
  updatedBy: string | null
}

export interface SiteWeekPatch {
  weekNo?: number
  reportNo?: string
  progress?: Record<string, number>
  /** Incremental map where `null` removes the key (blank cell in Excel). */
  progressPatch?: Record<string, number | null>
  manpower?: ManpowerRow[]
  keyWorks?: string[]
  nextWeekPlan?: string[]
  plannedPct?: number | null
  actualPct?: number | null
  designPct?: number | null
  handoverPct?: number | null
  confirmedAt?: string | null
  confirmNote?: string
}

export interface SitePayload {
  tracker: SiteTracker
  weeks: SiteWeek[]
  people: Record<string, string>
  now: string
}

export type SiteSaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'error'; message: string }
