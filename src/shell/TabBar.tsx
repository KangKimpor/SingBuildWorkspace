import { ChartNoAxesColumn, Eye, HardHat, SquarePen, SwatchBook } from '@/components/icons'
import { Link, useLocation } from 'react-router-dom'
import { Glass } from '@/components/glass/Glass'
import { useWorkspace } from '@/data'
import { materialPackage, projectPackage } from '@/mat/types'
import { hasProgress, isSiteTracker } from '@/nbc/companyProject'
import { aliases } from '@/nbc/views'

const ic = { size: 20, strokeWidth: 1.75, 'aria-hidden': true } as const

const progressTabs = [
  { view: 'overview', label: 'Overview', icon: <Eye {...ic} /> },
  { view: 'activities', label: 'Progress', icon: <ChartNoAxesColumn {...ic} /> },
  { view: 'update', label: 'Update', icon: <SquarePen {...ic} /> },
] as const
const siteTrackerTabs = [
  { view: 'overview', label: 'Overview', icon: <Eye {...ic} /> },
  { view: 'activities', label: 'Progress', icon: <ChartNoAxesColumn {...ic} /> },
  { view: 'update', label: 'Update', icon: <SquarePen {...ic} /> },
  { view: 'manpower', label: 'Manpower', icon: <HardHat {...ic} /> },
] as const
const materialsTab = { view: 'materials', label: 'Materials', icon: <SwatchBook {...ic} /> } as const

/** The tab a project view belongs to: legacy names follow their alias, Issues sits under Progress, no view is Overview. */
function tabFor(view = 'overview', hasMaterials = false, siteTracker = false) {
  const v = aliases[view] ?? view
  if (v === 'issues') return 'activities'
  if (v === 'materials' && hasMaterials) return 'materials'
  const base = siteTracker ? siteTrackerTabs : progressTabs
  return base.some((t) => t.view === v) ? v : 'overview'
}

/** Phone navigation inside a progress project: floating capsule dock (62 px + safe area). Hidden for material-only projects. */
export function TabBar() {
  const { pathname, search } = useLocation()
  const [, , id, view] = pathname.split('/')
  const weekParam = new URLSearchParams(search).get('week')
  const project = useWorkspace((s) => s.projects.find((p) => p.id === id))
  if (project && !hasProgress(project)) return null
  const siteTracker = project ? isSiteTracker(project) : false
  const hasMaterials = project ? !!materialPackage(project) : !!projectPackage(id ?? '')
  const base = siteTracker ? siteTrackerTabs : progressTabs
  const tabs = hasMaterials ? [...base, materialsTab] : base
  const current = tabFor(view || undefined, hasMaterials, siteTracker)
  return (
    <Glass as="nav" material="regular" className="tabbar" aria-label="Project tabs" data-testid="tabbar">
      {tabs.map((t) => {
        const keepWeek = weekParam && t.view !== 'materials' ? `?week=${encodeURIComponent(weekParam)}` : ''
        return (
          <Link
            key={t.view}
            className="tab"
            to={`/projects-progress/${id}/${t.view}${keepWeek}`}
            aria-current={t.view === current ? 'page' : undefined}
          >
            {t.icon}
            <span>{t.label}</span>
          </Link>
        )
      })}
    </Glass>
  )
}
