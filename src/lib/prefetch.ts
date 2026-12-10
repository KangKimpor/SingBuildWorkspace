/**
 * Active navigation targets warmed after first paint, one per idle callback so the work never
 * competes with input. Secondary/heavy screens (PageEditor, ExportWorkbook, ProjectBoard, QuickAdd,
 * Overlays, Tasks, Trash) remain on-demand.
 */
const chunks: (() => Promise<unknown>)[] = [
  () => import('@/pages/Projects'),
  () => import('@/nbc/NbcProject'),
  () => import('@/shell/SidebarContent'),
  () => import('@/pages/Settings'),
  () => import('@/mat/MaterialTracker'),
]

const START_DELAY = 6000

const idle = (callback: () => void) =>
  typeof requestIdleCallback === 'function'
    ? requestIdleCallback(callback, { timeout: 5000 })
    : setTimeout(callback, 300)

/**
 * Warm the route chunks after the first paint. These are static files from Vercel and the
 * service worker's precache; no Supabase request is made. Skipped when the browser asks to save data.
 */
export function prefetchRoutes(): () => void {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (!import.meta.env.PROD || connection?.saveData) return () => {}
  let cancelled = false
  const next = (index: number) => {
    if (cancelled || index >= chunks.length) return
    idle(() => {
      if (cancelled) return
      void chunks[index]!().catch(() => {}).finally(() => next(index + 1))
    })
  }
  // Wait out the largest contentful paint: first paint is not the end of the page's critical path,
  // and these requests would otherwise compete with it on slow connections.
  const start = window.setTimeout(() => next(0), START_DELAY)
  return () => { cancelled = true; clearTimeout(start) }
}
