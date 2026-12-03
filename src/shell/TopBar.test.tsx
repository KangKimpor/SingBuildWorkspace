import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, test } from 'vitest'
import { emptyContent, useWorkspace } from '@/data'
import { fixtureActivities, fixtureProject } from '@/nbc/test-fixture'
import { TopBar } from './TopBar'
import { SidebarContent } from './SidebarContent'

afterEach(() => {
  useWorkspace.setState({ ...structuredClone(emptyContent), scope: 'guest', sync: { kind: 'saved' } })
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
})
