import { expect, test, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const cloud = vi.hoisted(() => {
  type Row = { id: string; data: Record<string, unknown>; updated_at: string }
  const records = new Map<string, Row>()
  const queries: { table: string; select: string; gte?: string; gt?: string; in?: string[]; projectId?: string }[] = []
  let sequence = Date.parse('2026-01-01T00:00:00Z')
  const session = (id: string) => ({ user: { id, email: `${id}@singbuild.com` }, access_token: `token-${id}` })
  const state = {
    scope: 'account-test',
    records,
    queries,
    session,
    row(collection: string, id: string, data: Record<string, unknown>, owner?: string): Row {
      const row = { id, data: { ...data, id }, updated_at: new Date(sequence += 1000).toISOString() }
      records.set(`${owner ?? state.scope}:${collection}:${id}`, row)
      return row
    },
  }
  let signSeq = 0
  const storage = {
    createSignedUrl: vi.fn(async (path: string, ttl: number) => ({
      error: null,
      data: { signedUrl: `https://cdn.example/${path}?ttl=${ttl}&sig=${++signSeq}` },
    })),
    upload: vi.fn(async () => ({ error: null, data: { path: 'uploaded' } })),
  }
  const client = {
    auth: {
      onAuthStateChange: vi.fn(),
      getSession: vi.fn(async () => ({ data: { session: session(state.scope) }, error: null })),
    },
    realtime: { setAuth: vi.fn(async () => {}) },
    storage: { from: vi.fn(() => storage) },
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn((fn) => { queueMicrotask(() => fn('SUBSCRIBED')) }),
    })),
    removeChannel: vi.fn(async () => {}),
    from: vi.fn((table: string) => {
      let selectFields = '', minimum = '', strictMinimum = false, projectFilter = '', inIds: Set<string> | null = null
      const visible = () => [...records.entries()].filter(([key, row]) => {
        if (!key.includes(`:${table.slice(3)}:`)) return false
        if (projectFilter && row.data.projectId !== projectFilter) return false
        return true
      }).map(([, row]) => row).filter((r) => !inIds || inIds.has(r.id))

      const query = {
        select: (fields: string) => {
          selectFields = fields
          queries.push({
            table,
            select: fields,
            get in() { return inIds ? [...inIds] : undefined },
            get gte() { return !strictMinimum && minimum ? minimum : undefined },
            get gt() { return strictMinimum && minimum ? minimum : undefined },
            get projectId() { return projectFilter || undefined },
          })
          return query
        },
        eq: (key: string, value: string) => {
          if (key === 'project_id') projectFilter = value
          return query
        },
        in: (key: string, values: string[]) => {
          if (key === 'id') inIds = new Set(values)
          return query
        },
        gte: (key: string, value: string) => {
          if (key === 'updated_at') { minimum = value; strictMinimum = false }
          return query
        },
        gt: (key: string, value: string) => {
          if (key === 'updated_at') { minimum = value; strictMinimum = true }
          return query
        },
        order: () => query,
        range: async (start: number, end: number) => {
          const rows = visible().filter((r) => !minimum || (strictMinimum ? r.updated_at > minimum : r.updated_at >= minimum)).map((r) => {
            if (selectFields === 'id,updated_at') return { id: r.id, updated_at: r.updated_at }
            return structuredClone(r)
          }).slice(start, end + 1)
          return { error: null, data: rows }
        },
        maybeSingle: async () => ({ error: null, data: visible()[0] ?? null }),
        // oxlint-disable-next-line unicorn/no-thenable
        then: async (resolve: (val: unknown) => unknown) => {
          const rows = visible().map((r) => selectFields === 'id,updated_at' ? { id: r.id, updated_at: r.updated_at } : structuredClone(r))
          return resolve({ error: null, data: rows })
        },
      }
      return query
    }),
    rpc: vi.fn(async (_name: string, args: { collection?: string; record_id?: string; payload?: Record<string, unknown> }) => ({
      error: null,
      data: {
        conflict: false,
        row: { id: args?.record_id ?? 'row-1', updated_at: new Date(sequence += 1000).toISOString() },
      },
    })),
  }
  return { state, client, storage }
})

vi.mock('@/lib/supabase', () => ({
  supabase: cloud.client,
  hasStoredSession: () => true,
  initializeSupabase: async () => cloud.client,
}))

let mockSnapshot: { scope: string; content: any; watermarks?: Record<string, string>; lastFullPull?: string } | null = null
vi.mock('@/data/persistence', async () => ({
  ...await vi.importActual<typeof import('@/data/persistence')>('@/data/persistence'),
  collections: ['pages', 'projects', 'tasks', 'nbc_activities', 'nbc_submissions', 'nbc_summaries'],
  db: {
    snapshots: {
      get: async () => mockSnapshot ? structuredClone(mockSnapshot) : null,
      put: async (_item: any) => {},
    },
    outbox: {
      where: () => ({ equals: () => ({ toArray: async () => [] }) }),
      delete: async () => {},
    },
    versions: { get: async () => null, put: async () => {}, delete: async () => {} },
  },
}))

beforeEach(() => {
  cloud.state.queries.length = 0
  cloud.state.records.clear()
})

test('manifest reconcile only queries id,updated_at for large collections and does not refetch unchanged rows', async () => {
  const page1 = cloud.state.row('pages', 'page-1', { title: 'Page 1', blocks: [] })
  const page2 = cloud.state.row('pages', 'page-2', { title: 'Page 2', blocks: [] })

  mockSnapshot = {
    scope: 'account-test',
    content: {
      pages: [
        { id: 'page-1', title: 'Page 1', blocks: [], parentId: null, icon: 'note', isFavorite: false, deletedAt: null, updatedAt: page1.updated_at },
        { id: 'page-2', title: 'Page 2', blocks: [], parentId: null, icon: 'note', isFavorite: false, deletedAt: null, updatedAt: page2.updated_at },
      ],
      projects: [{ id: 'nbc-bp03', name: 'BP03', nbcBp03: true, workspace: 'team', color: 'blue', progress: 0, description: '', target: '', status: 'Planned' }],
      tasks: [],
      nbc_activities: [],
      nbc_submissions: [],
      nbc_summaries: [],
      scratchpad: '',
      taskViews: [],
    },
    watermarks: { pages: page2.updated_at },
    lastFullPull: new Date().toISOString(),
  }

  const { initializeData, refreshCollections } = await import('@/data/sync')
  await initializeData()
  cloud.state.queries.length = 0

  await refreshCollections(['pages'], { full: true })

  const pageQueries = cloud.state.queries.filter((q) => q.table === 'kw_pages')
  expect(pageQueries.some((q) => q.select === 'id,updated_at')).toBe(true)
  expect(pageQueries.some((q) => q.select === 'id,data,updated_at')).toBe(false)
})

test('manifest reconcile prunes deleted rows from workspace', async () => {
  const { useWorkspace } = await import('@/data')
  const { refreshCollections, applyRemotePatch } = await import('@/data/sync')

  const page1 = cloud.state.row('pages', 'page-1', { title: 'Page 1', blocks: [] })
  applyRemotePatch({
    pages: [
      { id: 'page-1', title: 'Page 1', blocks: [], parentId: null, icon: 'note', isFavorite: false, deletedAt: null, updatedAt: page1.updated_at },
      { id: 'page-2', title: 'Page 2', blocks: [], parentId: null, icon: 'note', isFavorite: false, deletedAt: null, updatedAt: new Date().toISOString() },
    ],
  })

  cloud.state.records.delete('account-test:pages:page-2')
  cloud.state.queries.length = 0

  await refreshCollections(['pages'], { full: true })

  const pages = useWorkspace.getState().pages
  expect(pages.find((p) => p.id === 'page-2')).toBeUndefined()
  expect(pages.find((p) => p.id === 'page-1')).toBeDefined()
})

test('delta refresh skips downloading row data when Realtime already applied the update', async () => {
  const { applyRealtimeRow, refreshCollections } = await import('@/data/sync')
  const updated = cloud.state.row('pages', 'page-1', { title: 'Live via Realtime', blocks: [] })

  expect(applyRealtimeRow('pages', updated)).toBe(true)
  cloud.state.queries.length = 0

  await refreshCollections(['pages'])
  const dataQueries = cloud.state.queries.filter((q) => q.table === 'kw_pages' && q.select === 'id,data,updated_at')
  expect(dataQueries).toHaveLength(0)
})

test('changedAppliedActivityIds only retains appliedEntries that actually changed', async () => {
  const { changedAppliedActivityIds } = await import('@/data/sync')
  const ids = changedAppliedActivityIds([
    { activityId: 'a-unchanged', previous: 0.25, progress: 0.25, remark: '', previousRemark: '' },
    { activityId: 'a-progress-changed', previous: 0.25, progress: 0.5, remark: '', previousRemark: '' },
    { activityId: 'a-remark-changed', previous: 0.25, progress: 0.25, remark: 'New note', previousRemark: '' },
  ])
  expect([...ids]).toEqual(['a-progress-changed', 'a-remark-changed'])
})

test('an edit writes only the rows it changed, even when other rows are rebuilt with identical content', async () => {
  const { useWorkspace } = await import('@/data')
  const { applyRemotePatch, flushPending, pendingCollectionIds } = await import('@/data/sync')
  const activity = (id: string) => ({ id, projectId: 'nbc-bp03', wbs: id, parentId: null, order: 0, name: id, editable: true, relativeWeight: 1, globalWeight: 1, progress: 0, history: [], updatedAt: '2026-01-01T00:00:00.000Z' })
  applyRemotePatch({ nbc_activities: [activity('a-1'), activity('a-2'), activity('a-3')] as never })
  cloud.client.rpc.mockClear()
  const state = useWorkspace.getState(), [same, edited, rebuilt] = state.nbc_activities!
  // a-1 keeps its object, a-2 changes and a-3 is a fresh copy with the same content.
  state.commitNbc({ nbc_activities: [same!, { ...edited!, progress: 0.5 }, { ...rebuilt! }], nbc_submissions: state.nbc_submissions, nbc_summaries: state.nbc_summaries })
  expect([...pendingCollectionIds('nbc_activities')]).toEqual(['a-2'])
  await flushPending(() => pendingCollectionIds('nbc_activities').size > 0)
  const writes = cloud.client.rpc.mock.calls
    .filter(([name]) => name === 'kw_workspace_write')
    .map(([, args]) => `${args.collection}:${args.record_id}`)
  expect(writes).toEqual(['nbc_activities:a-2'])
})

test('a change broadcast fetches only rows newer than the rendered version, in one request and one store update', async () => {
  const { useWorkspace } = await import('@/data')
  const { applyRemotePatch, receiveChangeNotice, refreshCollections, NOTICE_DELAY_MS } = await import('@/data/sync')
  const held = cloud.state.row('pages', 'page-held', { title: 'Held', blocks: [] })
  cloud.state.row('pages', 'page-stale', { title: 'Old', blocks: [] })
  applyRemotePatch({ pages: [] })
  // Seed the rendered versions through a full read, as a real client would hold them.
  await refreshCollections(['pages'], { full: true })
  expect(useWorkspace.getState().pages.map((p) => p.id).sort()).toEqual(['page-held', 'page-stale'])
  const newer = cloud.state.row('pages', 'page-stale', { title: 'Edited elsewhere', blocks: [] })
  const added = cloud.state.row('pages', 'page-new', { title: 'Created elsewhere', blocks: [] })
  cloud.state.queries.length = 0
  let updates = 0
  const unsubscribe = useWorkspace.subscribe((state, previous) => { if (state.pages !== previous.pages) updates++ })
  // Two statements in quick succession, one of them echoing a version this client already holds.
  receiveChangeNotice('pages', { collection: 'pages', rows: [{ id: held.id, updated_at: held.updated_at }, { id: newer.id, updated_at: newer.updated_at }] })
  receiveChangeNotice('pages', { collection: 'pages', rows: [{ id: added.id, updated_at: added.updated_at }] })
  await new Promise((resolve) => setTimeout(resolve, NOTICE_DELAY_MS + 50))
  unsubscribe()
  const fetches = cloud.state.queries.filter((q) => q.table === 'kw_pages')
  expect(fetches).toHaveLength(1)
  expect(fetches[0]!.in?.sort()).toEqual(['page-new', 'page-stale'])
  expect(updates).toBe(1)
  const titles = Object.fromEntries(useWorkspace.getState().pages.map((p) => [p.id, p.title]))
  expect(titles).toMatchObject({ 'page-held': 'Held', 'page-stale': 'Edited elsewhere', 'page-new': 'Created elsewhere' })
})

test('an acknowledged own write is never downloaded again when its broadcast arrives', async () => {
  const { useWorkspace } = await import('@/data')
  const { receiveChangeNotice, flushPending, pendingCollectionIds, NOTICE_DELAY_MS } = await import('@/data/sync')
  const id = useWorkspace.getState().addPage('Typed here')
  await flushPending(() => pendingCollectionIds('pages').size > 0)
  const saved = useWorkspace.getState().pages.find((p) => p.id === id)!
  cloud.state.queries.length = 0
  receiveChangeNotice('pages', { collection: 'pages', rows: [{ id, updated_at: saved.updatedAt! }] })
  await new Promise((resolve) => setTimeout(resolve, NOTICE_DELAY_MS + 50))
  expect(cloud.state.queries.filter((q) => q.table === 'kw_pages')).toHaveLength(0)
})

test('flushNotices re-checks versions after activeRun so Confirm/Reopen rows already fetched by refreshCollections are not downloaded twice', async () => {
  const { applyRemotePatch, receiveChangeNotice, refreshCollections, NOTICE_DELAY_MS } = await import('@/data/sync')
  const subId = 'nbc-bp03:2026-11-22:Tola'
  const v1 = cloud.state.row('nbc_submissions', subId, {
    projectId: 'nbc-bp03',
    weekStart: '2026-11-22',
    handler: 'Tola',
    status: 'draft',
    entries: [],
  })
  applyRemotePatch({
    projects: [{ id: 'nbc-bp03', name: 'BP03', nbcBp03: true, workspace: 'team', color: 'blue', progress: 0, description: '', target: '', status: 'Active' }],
    nbc_submissions: [{ ...v1.data, updatedAt: v1.updated_at } as never],
  })
  await refreshCollections(['nbc_submissions'], { full: true, projectId: 'nbc-bp03' })

  // Simulate Confirm: server writes v2 and broadcasts UPSERT while local versions still hold v1.
  const v2 = cloud.state.row('nbc_submissions', subId, {
    projectId: 'nbc-bp03',
    weekStart: '2026-11-22',
    handler: 'Tola',
    status: 'confirmed',
    entries: [],
  })
  receiveChangeNotice('nbc_submissions', { collection: 'nbc_submissions', rows: [{ id: subId, updated_at: v2.updated_at }] }, 'nbc-bp03')

  // Immediately after Confirm, submission-actions runs refreshCollections, which downloads v2 and updates versions.
  await refreshCollections(['nbc_submissions'], { projectId: 'nbc-bp03' })
  cloud.state.queries.length = 0

  // When flushNotices wakes up after NOTICE_DELAY_MS, v2 is already rendered -> zero duplicate fetches!
  await new Promise((resolve) => setTimeout(resolve, NOTICE_DELAY_MS + 50))
  expect(cloud.state.queries.filter((q) => q.table === 'kw_nbc_submissions')).toHaveLength(0)
})

test('project-scoped pull uses laterStamp(projectWatermark, globalWatermark) instead of stale per-project watermark', async () => {
  const { applyRemotePatch, refreshCollections, syncWorkspace } = await import('@/data/sync')
  const act1 = cloud.state.row('nbc_activities', 'nbc-bp03:1', {
    projectId: 'nbc-bp03', wbs: '1', parentId: null, order: 0, name: 'A1', editable: true, relativeWeight: 1, globalWeight: 1, progress: 0.1, history: [],
  })
  applyRemotePatch({
    projects: [{ id: 'nbc-bp03', name: 'BP03', nbcBp03: true, workspace: 'team', color: 'blue', progress: 0, description: '', target: '', status: 'Active' }],
    nbc_activities: [{ ...act1.data, updatedAt: act1.updated_at } as never],
  })
  // Seed per-project watermark at T1.
  await refreshCollections(['nbc_activities'], { full: true, projectId: 'nbc-bp03' })

  // Advance global nbc_activities watermark much further ahead (T2 = T1 + 5 minutes).
  const t2 = new Date(Date.parse(act1.updated_at) + 5 * 60_000).toISOString()
  cloud.state.records.set('account-test:nbc_activities:nbc-bp03:2', {
    id: 'nbc-bp03:2',
    data: { id: 'nbc-bp03:2', projectId: 'nbc-bp03', wbs: '2', parentId: null, order: 1, name: 'A2', editable: true, relativeWeight: 1, globalWeight: 1, progress: 0.2, history: [] },
    updated_at: t2,
  })
  await syncWorkspace(true)
  cloud.state.queries.length = 0

  // Next project-scoped refresh must query from T2 (minus 10s overlap), not stale T1!
  await refreshCollections(['nbc_activities'], { projectId: 'nbc-bp03' })
  const actQuery = cloud.state.queries.find((q) => q.table === 'kw_nbc_activities' && q.projectId === 'nbc-bp03')
  expect(actQuery).toBeDefined()
  expect(Date.parse(actQuery!.gt!)).toBe(Date.parse(t2) - 10_000)
})

test('0-change delta pull keeps nbc_activities array reference intact', async () => {
  const { useWorkspace } = await import('@/data')
  const { applyRemotePatch, refreshCollections } = await import('@/data/sync')
  const act = cloud.state.row('nbc_activities', 'nbc-bp03:ref', {
    projectId: 'nbc-bp03', wbs: '1', parentId: null, order: 0, name: 'Stable', editable: true, relativeWeight: 1, globalWeight: 1, progress: 0.5, history: [],
  })
  applyRemotePatch({
    projects: [{ id: 'nbc-bp03', name: 'BP03', nbcBp03: true, workspace: 'team', color: 'blue', progress: 0, description: '', target: '', status: 'Active' }],
    nbc_activities: [{ ...act.data, updatedAt: act.updated_at } as never],
  })
  await refreshCollections(['nbc_activities'], { full: true })
  const before = useWorkspace.getState().nbc_activities

  // Delta pull with zero remote changes must not allocate a new nbc_activities array.
  await refreshCollections(['nbc_activities'])
  expect(useWorkspace.getState().nbc_activities).toBe(before)
})

test('files.ts caches and dedupes 6h signed URLs in sessionStorage, sets immutable cacheControl, and skips JSON.parse when no local-file refs exist', async () => {
  const { resolveFile, clearSignedUrlCache, uploadWorkspaceFile, syncWorkspaceFiles } = await import('@/data/files')
  const { useWorkspace } = await import('@/data')
  clearSignedUrlCache()
  cloud.storage.createSignedUrl.mockClear()
  cloud.storage.upload.mockClear()

  // Concurrent resolveFile calls for the same storage path dedupe to one createSignedUrl call (6h TTL).
  const [urlA, urlB] = await Promise.all([
    resolveFile('storage:user/1/photo.png'),
    resolveFile('storage:user/1/photo.png'),
  ])
  expect(urlA).toBe(urlB)
  expect(cloud.storage.createSignedUrl).toHaveBeenCalledTimes(1)
  expect(cloud.storage.createSignedUrl).toHaveBeenCalledWith('user/1/photo.png', 21600)

  // Subsequent call hits cache; entry is persisted in sessionStorage.
  const urlC = await resolveFile('storage:user/1/photo.png')
  expect(urlC).toBe(urlA)
  expect(cloud.storage.createSignedUrl).toHaveBeenCalledTimes(1)
  expect(sessionStorage.getItem('kw-files-signed-urls')).toContain('user/1/photo.png')

  // clearSignedUrlCache (invoked on sign-out) purges both memory and sessionStorage.
  clearSignedUrlCache()
  expect(sessionStorage.getItem('kw-files-signed-urls')).toBeNull()
  const urlD = await resolveFile('storage:user/1/photo.png')
  expect(urlD).not.toBe(urlA)
  expect(cloud.storage.createSignedUrl).toHaveBeenCalledTimes(2)

  // Uploads send cacheControl: '31536000'.
  useWorkspace.setState({ scope: 'account-test' })
  const file = new File(['hello'], 'note.txt', { type: 'text/plain' })
  await uploadWorkspaceFile(file)
  expect(cloud.storage.upload).toHaveBeenCalledWith(
    expect.stringMatching(/^account-test\/.+\/note\.txt$/),
    file,
    { cacheControl: '31536000' },
  )

  // syncWorkspaceFiles returns the exact record reference when no local-file: references exist.
  const payload = { id: 'p-1', title: 'No attachments', entries: [{ a: 1 }] }
  const out = await syncWorkspaceFiles(payload, 'account-test')
  expect(out).toBe(payload)
})

test('contentOf preserves already-normalized NBC arrays and useProjects isolates NBC projects from task edits', async () => {
  const { contentOf, useProjects, useWorkspace } = await import('@/data')
  const submissions = [{ id: 'nbc-bp03:2026-11-22:Tola', projectId: 'nbc-bp03', weekStart: '2026-11-22', handler: 'Tola', status: 'draft', entries: [] }] as never
  const summaries = [{ id: 'nbc-bp03:2026-11-22', projectId: 'nbc-bp03', weekStart: '2026-11-22', overall: 0.5 }] as never
  const sample = {
    pages: [],
    projects: [],
    tasks: [],
    scratchpad: '',
    taskViews: [],
    nbc_activities: [],
    nbc_submissions: submissions,
    nbc_summaries: summaries,
  }
  const normalized = contentOf(sample)
  expect(normalized.nbc_submissions).toBe(submissions)
  expect(normalized.nbc_summaries).toBe(summaries)

  // Seed store with one NBC project + one personal project + one task.
  const nbcProject = { id: 'nbc-bp03', name: 'BP03', nbcBp03: true, workspace: 'team' as const, color: 'blue' as const, progress: 0, description: '', target: '', status: 'Active' as const }
  const personalProject = { id: 'personal-1', name: 'Personal', workspace: 'personal' as const, color: 'blue' as const, progress: 0, description: '', target: '', status: 'Active' as const }
  const task1 = { id: 'task-1', title: 'Initial', projectId: 'personal-1', status: 'Not started' as const, priority: 'Medium' as const, due: '', notes: '', subtasks: [] }
  const activity = { id: 'nbc-bp03:1', projectId: 'nbc-bp03', wbs: '1', parentId: null, order: 0, name: 'Leaf', editable: true, relativeWeight: 1, globalWeight: 1, progress: 0.75, history: [] }

  useWorkspace.setState({
    scope: 'guest',
    projects: [nbcProject, personalProject],
    tasks: [task1],
    nbc_activities: [activity as never],
  })

  const { result } = renderHook(() => useProjects())
  const firstList = result.current
  const firstNbc = firstList.find((p) => p.id === 'nbc-bp03')!
  expect(firstNbc.progress).toBeCloseTo(0.75)

  // Task title edit (no progress change): entire list reference and NBC summary stay identical.
  act(() => {
    useWorkspace.setState({ tasks: [{ ...task1, title: 'Renamed' }] })
  })
  expect(result.current).toBe(firstList)
  expect(result.current.find((p) => p.id === 'nbc-bp03')).toBe(firstNbc)

  // Task completion change: personal project progress updates, NBC project keeps exact object identity.
  act(() => {
    useWorkspace.setState({ tasks: [{ ...task1, status: 'Done' }] })
  })
  expect(result.current.find((p) => p.id === 'personal-1')?.progress).toBe(1)
  expect(result.current.find((p) => p.id === 'nbc-bp03')).toBe(firstNbc)
})
