// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { EmailCard } from '../email-card'
import { DEFAULT_CHANGELOG_SETTINGS, type ChangelogSettings } from '@/lib/shared/changelog-settings'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    hash,
    children,
  }: {
    to: string
    search?: Record<string, string>
    hash?: string
    children: React.ReactNode
  }) => (
    <a href={`${to}${search ? `?${new URLSearchParams(search)}` : ''}${hash ? `#${hash}` : ''}`}>
      {children}
    </a>
  ),
}))
let permissions: string[] = ['settings.manage']
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => new Set(permissions),
  useHasPermission: () => true,
}))
vi.mock('../csv-import-section', () => ({ CsvImportSection: () => null }))
vi.mock('@/components/admin/channels/surface-sender-row', () => ({
  SurfaceSenderRow: ({ surface }: { surface: string }) => <p>sender for {surface}</p>,
}))

afterEach(() => {
  cleanup()
  permissions = ['settings.manage']
})

function renderCard(patch: Partial<ChangelogSettings>, onChange = vi.fn()) {
  renderInEnglish(
    <EmailCard settings={{ ...DEFAULT_CHANGELOG_SETTINGS, ...patch }} onChange={onChange} />
  )
  return onChange
}

describe('EmailCard send switch', () => {
  it('reads on when emails are not disabled', () => {
    renderCard({ emailsDisabled: false })
    const sw = screen.getByRole('switch', { name: 'Send changelog emails' })
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('reads off when the stored disabled flag is true', () => {
    renderCard({ emailsDisabled: true })
    const sw = screen.getByRole('switch', { name: 'Send changelog emails' })
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })

  it('turning it off stores emailsDisabled true', () => {
    const onChange = renderCard({ emailsDisabled: false })
    fireEvent.click(screen.getByRole('switch', { name: 'Send changelog emails' }))
    expect(onChange).toHaveBeenCalledWith({ emailsDisabled: true })
  })

  it('turning it on stores emailsDisabled false', () => {
    const onChange = renderCard({ emailsDisabled: true })
    fireEvent.click(screen.getByRole('switch', { name: 'Send changelog emails' }))
    expect(onChange).toHaveBeenCalledWith({ emailsDisabled: false })
  })

  it('has no inverted Disable switch', () => {
    renderCard({})
    expect(screen.queryByText(/Disable changelog emails/)).toBeNull()
  })
})

describe('EmailCard sender', () => {
  it('shows the address changelog email comes from', () => {
    renderCard({})
    expect(screen.getByText('sender for changelog')).toBeTruthy()
  })
})

describe('EmailCard link to all emails', () => {
  it('links to the Changelog group of Settings > Email', () => {
    renderCard({})
    const link = screen.getByRole('link', { name: /All emails/ })
    expect(link.getAttribute('href')).toBe('/admin/settings/email?tab=emails#group-changelog')
  })

  it('shows the link to a changelog manager, who can open the Email page', () => {
    permissions = ['changelog.manage']
    renderCard({})
    expect(screen.getByRole('link', { name: /All emails/ })).toBeTruthy()
  })

  it('hides the link from a viewer who cannot open the Email page', () => {
    permissions = ['feedback.view']
    renderCard({})
    expect(screen.queryByRole('link', { name: /All emails/ })).toBeNull()
  })

  it('keeps the live switch', () => {
    renderCard({})
    expect(screen.getByRole('switch', { name: 'Send changelog emails' })).toBeTruthy()
  })
})
