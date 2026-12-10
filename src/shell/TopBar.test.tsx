import { Profiler } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { emptyContent, useWorkspace } from '@/data'
import { fixtureActivities, fixtureProject } from '@/nbc/test-fixture'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { PhoneTopBar } from './PhoneTopBar'
import { useCrumb } from './routes'
import { useShell } from './store'
import { TopBar } from './TopBar'
import { SidebarContent } from './SidebarContent'

afterEach(() => {
  useWorkspace.setState({ ...structuredClone(emptyContent), scope: 'guest', sync: { kind: 'saved' } })
  useShell.setState({ sidebarOpen: true, drawerOpen: false, sheet: null })
})

describe('TopBar', () => {
  test('omits the breadcrumb and hides the bar on desktop progress screens until sync fails', () => {
    useWorkspace.setState({ scope: 'user-1', sync: { kind: 'saved' } })
    const { container, rerender } = render(
      <MemoryRouter>
        <TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" />
      </MemoryRouter>,
    )
    expect(container.querySelector('.topbar')).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    expect(screen.queryByTestId('sync-pill')).toBeNull()

    useWorkspace.setState({ scope: 'guest', sync: { kind: 'saved' } })
    rerender(<MemoryRouter><TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" /></MemoryRouter>)
    expect(container.querySelector('.topbar')).toBeNull()
    expect(screen.queryByTestId('sync-pill')).toBeNull()

    useWorkspace.setState({ scope: 'user-1', sync: { kind: 'saving' } })
    rerender(<MemoryRouter><TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" /></MemoryRouter>)
    expect(container.querySelector('.topbar')).toBeNull()
    expect(screen.queryByTestId('sync-pill')).toBeNull()

    useWorkspace.setState({ scope: 'user-1', sync: { kind: 'offline', pending: 2 } })
    rerender(<MemoryRouter><TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" /></MemoryRouter>)
    expect(container.querySelector('.topbar')).toBeNull()
    expect(screen.queryByTestId('sync-pill')).toBeNull()

    useWorkspace.setState({ scope: 'user-1', sync: { kind: 'error', reason: 'Network timeout' } })
    rerender(<MemoryRouter><TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" /></MemoryRouter>)
    expect(container.querySelector('.topbar')).not.toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    const pill = screen.getByTestId('sync-pill')
    expect(pill).toHaveAttribute('data-state', 'error')
    expect(pill).toHaveAttribute('data-tone', 'error')
    expect(pill).toHaveAttribute('title', 'Network timeout')
    expect(pill.querySelector('svg')).toBeTruthy()
    expect(pill).toHaveTextContent('Retry')
    expect(pill.textContent).not.toContain('Sync failed')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  test('keeps the sidebar drawer button on tablet and command palette on non-progress, non-settings screens without a breadcrumb', () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <TopBar crumb={{ label: 'NBC BP03 – Pan Pacific Hotel', parent: 'Projects Progress' }} bp="medium" />
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: 'Open sidebar' })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open command palette' })).toBeNull()

    rerender(
      <MemoryRouter>
        <TopBar crumb={{ label: 'Settings' }} bp="expanded" />
      </MemoryRouter>,
    )
    expect(container.querySelector('.topbar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open command palette' })).toBeNull()

    rerender(
      <MemoryRouter>
        <TopBar crumb={{ label: 'Workspace' }} bp="expanded" />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: 'Open sidebar' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open command palette' })).toBeTruthy()
  })

  test('does not re-render on saving/saved/offline transitions on desktop progress screens', () => {
    useWorkspace.setState({ scope: 'user-1', sync: { kind: 'saved' } })
    const onRender = vi.fn()
    const { container } = render(
      <MemoryRouter>
        <Profiler id="topbar" onRender={onRender}>
          <TopBar crumb={{ label: 'Overview', parent: 'Projects Progress' }} bp="expanded" />
        </Profiler>
      </MemoryRouter>,
    )
    expect(container.querySelector('.topbar')).toBeNull()
    expect(onRender).toHaveBeenCalledTimes(1)

    act(() => {
      useWorkspace.setState({ sync: { kind: 'saving' } })
      useWorkspace.setState({ sync: { kind: 'saved' } })
      useWorkspace.setState({ sync: { kind: 'offline', pending: 3 } })
      useWorkspace.setState({ sync: { kind: 'saved' } })
    })
    expect(container.querySelector('.topbar')).toBeNull()
    expect(onRender).toHaveBeenCalledTimes(1)
  })
})

describe('SidebarContent', () => {
  test('lists the Material List under Update Progress, and the logo is not a button or a link', () => {
    useWorkspace.setState({ ...structuredClone(emptyContent), scope: 'guest', projects: [fixtureProject], nbc_activities: fixtureActivities() })
    render(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview']}>
        <SidebarContent />
      </MemoryRouter>,
    )
    const views = screen.getAllByRole('link').map((link) => link.getAttribute('href')).filter((href) => href?.includes('/nbc-bp03/'))
    expect(views.indexOf('/projects-progress/nbc-bp03/materials')).toBe(views.indexOf('/projects-progress/nbc-bp03/update') + 1)
    const brand = document.querySelector('.sidebar-home')!
    expect(brand.closest('a, button')).toBeNull()
    expect(brand.querySelector('a, button')).toBeNull()
  })

  test('omits the needs-attention count badge on the Overview tab', () => {
    useWorkspace.setState({
      ...structuredClone(emptyContent),
      scope: 'guest',
      projects: [fixtureProject],
      nbc_activities: fixtureActivities(),
    })
    render(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview']}>
        <SidebarContent />
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'Overview' })).toBeTruthy()
    expect(document.querySelector('.nav-badge')).toBeNull()
    expect(screen.queryByText(/needing attention/i)).toBeNull()
  })

  test('omits hidden project view links when collapsed to rail mode and restores them when expanded', () => {
    useWorkspace.setState({
      ...structuredClone(emptyContent),
      scope: 'guest',
      projects: [fixtureProject],
      nbc_activities: fixtureActivities(),
    })
    useShell.setState({ sidebarOpen: false })
    const { container, rerender } = render(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview']}>
        <SidebarContent />
      </MemoryRouter>,
    )
    expect(container.querySelector('.nav-project-views-wrap')).toBeNull()
    expect(container.querySelector('.nav-rail-tile')).not.toBeNull()
    expect(container.querySelectorAll('.nav-rail-pop-link').length).toBe(4)

    act(() => { useShell.setState({ sidebarOpen: true }) })
    rerender(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview']}>
        <SidebarContent />
      </MemoryRouter>,
    )
    expect(container.querySelector('.nav-project-views-wrap')).not.toBeNull()
    expect(container.querySelector('.nav-rail-tile')).toBeNull()
  })
})

describe('useCrumb', () => {
  test('stays referentially stable across nbc_activities and tasks updates on project routes', () => {
    useWorkspace.setState({
      ...structuredClone(emptyContent),
      scope: 'guest',
      projects: [fixtureProject],
      nbc_activities: fixtureActivities(),
    })
    const renders = vi.fn()
    const { result } = renderHook(() => {
      renders()
      return useCrumb('/projects-progress/nbc-bp03/overview')
    })
    const initial = result.current
    expect(initial.label).toBe(fixtureProject.name)
    expect(initial.parent).toBe('Projects Progress')
    expect(renders).toHaveBeenCalledTimes(1)

    act(() => {
      useWorkspace.setState({ nbc_activities: [...fixtureActivities()] })
      useWorkspace.setState({ tasks: [] })
    })
    expect(renders).toHaveBeenCalledTimes(1)
    expect(result.current).toBe(initial)
    expect(result.current.meta).toBe(initial.meta)
  })
})

describe('PhoneTopBar', () => {
  test('sets data-back only when a back link is rendered', () => {
    const first = render(
      <MemoryRouter initialEntries={['/settings/account']}>
        <PhoneTopBar crumb={{ label: 'Settings' }} />
      </MemoryRouter>,
    )
    expect(first.container.querySelector('.ptopbar')).toHaveAttribute('data-back', 'true')
    first.unmount()

    const second = render(
      <MemoryRouter initialEntries={['/projects-progress']}>
        <PhoneTopBar crumb={{ label: 'Projects Progress' }} />
      </MemoryRouter>,
    )
    expect(second.container.querySelector('.ptopbar')).not.toHaveAttribute('data-back')
    second.unmount()
  })
})

describe('GlassSelect', () => {
  test('defers menu listbox DOM until opened and preserves adornment, suffix and keyboard selection', () => {
    const onChange = vi.fn()
    render(
      <GlassSelect
        aria-label="Status"
        defaultValue="a"
        onChange={onChange}
        adornment={(v) => <span data-testid={`pre-${v}`}>*</span>}
        suffix={(v) => <span data-testid={`suf-${v}`}>!</span>}
      >
        <option value="a">Alpha</option>
        <option value="b">Beta</option>
      </GlassSelect>,
    )
    const trigger = screen.getByRole('combobox', { name: 'Status' })
    expect(trigger).toHaveTextContent('*Alpha!')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const listbox = screen.getByRole('listbox', { name: 'Status' })
    expect(listbox).toBeTruthy()
    const beta = screen.getByRole('option', { name: '*Beta!' })
    fireEvent.click(beta)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveTextContent('*Beta!')
  })
})
