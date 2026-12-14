import { describe, expect, it } from 'vitest'
import { materialPackage, workbookPackage } from '@/mat/types'
import { companyProjectName } from './AddProjectDialog'
import { hasProgress, projectHome } from './companyProject'

describe('company projects (D-141)', () => {
  it('opens BP projects on Overview and material-only projects on their Material List', () => {
    expect(hasProgress({ id: 'nbc-bp03' })).toBe(true)
    expect(projectHome({ id: 'nbc-bp03' })).toBe('/projects-progress/nbc-bp03/overview')
    expect(hasProgress({ id: 'chamkarmon', progressTracking: false })).toBe(false)
    expect(projectHome({ id: 'chamkarmon', progressTracking: false })).toBe('/projects-progress/chamkarmon/materials')
  })

  it('takes the material list package from the project, else from a BP id', () => {
    expect(materialPackage({ id: 'nbc-bp02' })).toBe('bp02')
    expect(materialPackage({ id: 'chamkarmon', materials: 'chamkarmon' })).toBe('chamkarmon')
    expect(materialPackage({ id: 'personal-1' })).toBeNull()
    expect(workbookPackage('bp04')).toBe(true)
    expect(workbookPackage('chamkarmon')).toBe(false)
  })

  it('joins the name and building the way the sidebar splits them', () => {
    expect(companyProjectName(' Chamkarmon ', 'Mixed Use Building')).toBe('Chamkarmon – Mixed Use Building')
    expect(companyProjectName('Chamkarmon', ' ')).toBe('Chamkarmon')
  })
})
