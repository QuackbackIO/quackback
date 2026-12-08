// @vitest-environment happy-dom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { navigateAfterAuth } from '../post-auth-navigation'

describe('navigateAfterAuth', () => {
  let assignSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    assignSpy = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  })

  afterEach(() => {
    assignSpy.mockRestore()
  })

  it('full-navigates (window.location.assign) to a team surface (/admin)', () => {
    const clientNavigate = vi.fn()
    navigateAfterAuth('/admin', clientNavigate)
    expect(assignSpy).toHaveBeenCalledWith('/admin')
    expect(clientNavigate).not.toHaveBeenCalled()
  })

  it('calls clientNavigate for a portal-local destination (/roadmap)', () => {
    const clientNavigate = vi.fn()
    navigateAfterAuth('/roadmap', clientNavigate)
    expect(clientNavigate).toHaveBeenCalled()
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('full-navigates to a server route no page answers (a file link opened from an email)', () => {
    const clientNavigate = vi.fn()
    navigateAfterAuth('/api/files/post/post_1/file_1?download=1', clientNavigate)
    expect(assignSpy).toHaveBeenCalledWith('/api/files/post/post_1/file_1?download=1')
    expect(clientNavigate).not.toHaveBeenCalled()
  })

  it('keeps the deep link hash the redirect to sign-in carried along', () => {
    window.history.replaceState(null, '', '/?auth=signin#comments')
    navigateAfterAuth('/admin/feedback?status=open', vi.fn())
    expect(assignSpy).toHaveBeenCalledWith('/admin/feedback?status=open#comments')
    assignSpy.mockClear()
    navigateAfterAuth('/admin/feedback#own', vi.fn())
    expect(assignSpy).toHaveBeenCalledWith('/admin/feedback#own')
    window.history.replaceState(null, '', '/')
  })
})
