import { ChartNoAxesColumn, Eye, SquarePen, SwatchBook } from '@/components/icons'
import { Link, useLocation } from 'react-router-dom'
import { Glass } from '@/components/glass/Glass'
import { useWorkspace } from '@/data'
import { materialPackage, projectPackage } from '@/mat/types'
import { hasProgress } from '@/nbc/companyProject'
import { aliases } from '@/nbc/views'

const ic = { size: 22, strokeWidth: 1.75, 'aria-hidden': true } as const

const progressTabs = [
  { view: 'overview', label: 'Overview', icon: <Eye {...ic} /> },
  { view: 'activities', label: 'Progress', icon: <ChartNoAxesColumn {...ic} /> },
  { view: 'update', label: 'Update', icon: <SquarePen {...ic} /> },
] as const
const materialsTab = { view: 'materials', label: 'Materials', icon: <SwatchBook {...ic} /> } as const

/** The tab a project view belongs to: legacy names follow their alias, Issues sits under Progress, no view is Overview. */
function tabFor(view = 'overview', hasMaterials = false) {
  const v = aliases[view] ?? view
  if (v === 'issues') return 'activities'
  if (v === 'materials' && hasMaterials) return 'materials'
  return progressTabs.some((t) => t.view === v) ? v : 'overview'
}

/** Phone navigation inside a progress project: its views, 64 px plus the safe area. Hidden for material-only projects. */
export function TabBar() {
  const [, , id, view] = useLocation().pathname.split('/')
  const project = useWorkspace((s) => s.projects.find((p) => p.id === id))
  if (project && !hasProgress(project)) return null
  const hasMaterials = project ? !!materialPackage(project) : !!projectPackage(id ?? '')
  const tabs = hasMaterials ? [...progressTabs, materialsTab] : progressTabs
  const current = tabFor(view || undefined, hasMaterials)
  return (
    <Glass as="nav" material="regular" className="tabbar" aria-label="Project tabs" data-testid="tabbar">
      {tabs.map((t) => (
        <Link
          key={t.view}
          className="tab"
          to={`/projects-progress/${id}/${t.view}`}
          aria-current={t.view === current ? 'page' : undefined}
        >
          {t.icon}
          <span>{t.label}</span>
        </Link>
      ))}
    </Glass>
  )
}
