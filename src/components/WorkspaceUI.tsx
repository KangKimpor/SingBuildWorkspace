import { projectHome } from '@/nbc/companyProject'
import {
  BarChart3,
  BookOpen,
  FileText,
  Flag,
  Globe,
  LayoutDashboard,
  Lightbulb,
  NotebookPen,
  Smartphone,
  Star,
  HardHat,
  Hammer,
  Wrench,
  Construction,
  Building2,
  Warehouse,
  Truck,
  Ruler,
  Paintbrush,
  Drill,
  BrickWall,
  Pickaxe,
} from '@/components/icons'
import type { CSSProperties, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useProjects } from '@/data'
import type { PaletteColor, ProjectSummary, TaskStatus } from '@/data'

export const statusColor: Record<TaskStatus, PaletteColor> = {
  'Not started': 'gray',
  'In progress': 'blue',
  'In review': 'purple',
  Blocked: 'red',
  Done: 'green',
}
export function tint(color: PaletteColor): CSSProperties {
  return {
    '--tint': `var(--c-${color})`,
    '--tint-bg': `var(--chip-${color})`,
  } as CSSProperties
}
export const projectIcons = {
  website: Globe,
  mobile: Smartphone,
  planning: BarChart3,
  star: Star,
  book: BookOpen,
  layout: LayoutDashboard,
  flag: Flag,
  bulb: Lightbulb,
  note: NotebookPen,
  'hard-hat': HardHat,
  hammer: Hammer,
  wrench: Wrench,
  construction: Construction,
  building: Building2,
  warehouse: Warehouse,
  truck: Truck,
  ruler: Ruler,
  paintbrush: Paintbrush,
  drill: Drill,
  'brick-wall': BrickWall,
  pickaxe: Pickaxe,
} satisfies Record<string, typeof FileText>
/** NBC projects (Pan Pacific hotels) all show the client's emblem. */
export const BRAND_ICON = 'pan-pacific'
/** Projects with their own picture: the client's emblem, or a rendering of the building (Chamkarmon). */
const BRAND_IMAGES: Record<string, { src: string; photo?: boolean }> = {
  [BRAND_ICON]: { src: '/brand/pan-pacific.png' },
  chamkarmon: { src: '/brand/chamkarmon.webp', photo: true },
}
export const projectTile = (project: { icon?: string; id: string; nbcBp03?: boolean; materials?: string }) =>
  project.materials === 'chamkarmon' ? 'chamkarmon' : project.nbcBp03 ? BRAND_ICON : project.icon || project.id
export function Tile({
  name,
  color = 'blue',
}: {
  name: string
  color?: PaletteColor
}) {
  const brand = BRAND_IMAGES[name]
  if (brand) return <span className="icon-tile icon-tile-brand" data-photo={brand.photo || undefined}><img src={brand.src} alt="" width={48} height={48} /></span>
  const Icon = (projectIcons as Record<string, typeof FileText>)[name] ?? FileText
  return (
    <span className="icon-tile" style={tint(color)}>
      {/^(storage:|local-file:)/.test(name) ? (
        <UploadedIcon source={name} />
      ) : /\p{Extended_Pictographic}/u.test(name) ? (
        <span aria-hidden="true">{name}</span>
      ) : (
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      )}
    </span>
  )
}
function UploadedIcon({ source }: { source: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let active = true
    void import('@/data/files')
      .then((module) => module.resolveFile(source))
      .then((value) => {
        if (active) setUrl(value)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [source])
  return url ? (
    <img
      src={url}
      width={16}
      height={16}
      alt=""
      style={{ objectFit: 'cover', borderRadius: 'var(--radius-chip)' }}
    />
  ) : (
    <FileText size={16} aria-hidden="true" />
  )
}
export function Badge({
  color = 'gray',
  children,
}: {
  color?: PaletteColor
  children: ReactNode
}) {
  return (
    <span className="status-badge" style={tint(color)}>
      {children}
    </span>
  )
}
export function ProjectCard({ project }: { project: ProjectSummary }) {
  return (
    <Link
      className="project-card flat-card"
      to={project.nbcBp03 ? projectHome(project) : `/projects/${project.id}/table`}
      style={tint(project.color)}
    >
      <div className="row-between">
        <Tile name={projectTile(project)} color={project.color} />
        {project.nbcBp03 && <span className="project-percent">
          {Math.round(project.progress * 100)}%
        </span>}
      </div>
      <div>
        <h3>{project.name}</h3>
        <p>{project.description}</p>
      </div>
      {project.nbcBp03 && <div className="progress-track">
        <span style={{ width: `${project.progress * 100}%` }} />
      </div>}
      <div className="row-between muted small">
        <span className="inline">
          <Flag size={13} /> Due {formatDate(project.target)}
        </span>
        <span className="owner-avatar">K</span>
      </div>
    </Link>
  )
}
export function ProjectCards({ workspace, progressOnly = false }: { workspace?: 'team' | 'personal'; progressOnly?: boolean } = {}) {
  return (
    <div className="project-grid">
      {useProjects().filter((p) => progressOnly ? p.nbcBp03 : !p.nbcBp03 && (!workspace || (p.workspace ?? 'personal') === workspace)).map((p) => (
        <ProjectCard key={p.id} project={p} />
      ))}
    </div>
  )
}
export function formatDate(value: string): string {
  if (!value) return 'No date'
  const date = new Date(`${value}T12:00:00`)
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid time value')
  return `${date.toDateString().slice(4, 7)} ${date.getDate()}`
}
