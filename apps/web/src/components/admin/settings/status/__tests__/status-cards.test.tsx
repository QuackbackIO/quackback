// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { IntlProvider } from 'react-intl'
import ar from '@/locales/ar.json'
import { StatusVisibilityCard } from '../status-visibility-card'
import { StatusDangerCard } from '../status-danger-card'
import { StatusNotificationsCard } from '../status-notifications-card'
import { StatusMessengerCard } from '../status-messenger-card'
import { DEFAULT_STATUS_SETTINGS } from '@/lib/shared/status-settings'

const { clearMutateAsync } = vi.hoisted(() => ({
  clearMutateAsync: vi.fn().mockResolvedValue({ incidents: 2 }),
}))

vi.mock('@/lib/client/hooks/use-segments-queries', () => ({
  useSegments: () => ({ data: [], isLoading: false }),
}))
vi.mock('@/components/admin/segments/segment-multi-select', () => ({
  SegmentMultiSelect: () => <div data-testid="segment-select" />,
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useClearStatusHistory: () => ({ mutateAsync: clearMutateAsync, isPending: false }),
}))
vi.mock('@/components/admin/channels/surface-sender-row', () => ({
  SurfaceSenderRow: ({ surface }: { surface: string }) => <p>sender for {surface}</p>,
}))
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
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  cleanup()
  permissions = ['settings.manage']
  clearMutateAsync.mockClear()
})

describe('StatusVisibilityCard', () => {
  it('uses the shared visibility vocabulary', () => {
    renderInEnglish(<StatusVisibilityCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />)
    expect(screen.getByRole('radio', { name: /Everyone/ }).getAttribute('aria-checked')).toBe(
      'true'
    )
    expect(screen.getByRole('radio', { name: /Signed-in users/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Specific segments/ })).toBeTruthy()
    expect(screen.queryByText('Logged-in users')).toBeNull()
  })

  it('maps tiles to the stored audience values', () => {
    const onChange = vi.fn()
    renderInEnglish(<StatusVisibilityCard settings={DEFAULT_STATUS_SETTINGS} onChange={onChange} />)
    fireEvent.click(screen.getByRole('radio', { name: /Signed-in users/ }))
    expect(onChange).toHaveBeenLastCalledWith({ audience: 'authenticated' })
    fireEvent.click(screen.getByRole('radio', { name: /Specific segments/ }))
    expect(onChange).toHaveBeenLastCalledWith({ audience: 'segments' })
  })

  it('shows the segment picker only for the segments audience', () => {
    const { rerender } = renderInEnglish(
      <StatusVisibilityCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
    )
    expect(screen.queryByTestId('segment-select')).toBeNull()
    rerender(
      <StatusVisibilityCard
        settings={{ ...DEFAULT_STATUS_SETTINGS, audience: 'segments' }}
        onChange={() => {}}
      />
    )
    expect(screen.getByTestId('segment-select')).toBeTruthy()
  })
})

describe('StatusDangerCard', () => {
  it('does not clear until the confirm dialog is accepted', () => {
    renderInEnglish(<StatusDangerCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }))
    expect(clearMutateAsync).not.toHaveBeenCalled()
    expect(screen.getByText('Delete incident history?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete incident history' }))
    expect(clearMutateAsync).toHaveBeenCalledTimes(1)
  })
})

describe('StatusNotificationsCard', () => {
  it('shows the address status email comes from', () => {
    renderInEnglish(
      <StatusNotificationsCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
    )
    expect(screen.getByText('sender for status')).toBeTruthy()
  })
})

describe('StatusNotificationsCard emails link', () => {
  it('is titled Emails and keeps its switch', () => {
    renderInEnglish(
      <StatusNotificationsCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
    )
    expect(screen.getByRole('heading', { name: 'Emails' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Notifications' })).toBeNull()
    expect(
      screen.getByRole('switch', {
        name: 'Email subscribers when an incident is published or maintenance is scheduled',
      })
    ).toBeTruthy()
  })

  it('links to the Status group of Settings > Email', () => {
    renderInEnglish(
      <StatusNotificationsCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
    )
    expect(screen.getByRole('link', { name: /All emails/ }).getAttribute('href')).toBe(
      '/admin/settings/email?tab=emails#group-status'
    )
  })

  it('hides the link from a viewer who cannot open the Email page', () => {
    permissions = ['feedback.view']
    renderInEnglish(
      <StatusNotificationsCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
    )
    expect(screen.queryByRole('link', { name: /All emails/ })).toBeNull()
  })
})

describe('the status page settings in the teammate language', () => {
  it('reads the visibility card and the danger zone in Arabic', () => {
    render(
      <IntlProvider locale="ar" messages={ar}>
        <StatusVisibilityCard settings={DEFAULT_STATUS_SETTINGS} onChange={() => {}} />
        <StatusDangerCard />
      </IntlProvider>
    )
    expect(screen.getByText('من يمكنه رؤية صفحة الحالة.')).toBeTruthy()
    expect(screen.getByText('شرائح محددة')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'مسح السجل' })).toBeTruthy()
  })
})

describe('StatusMessengerCard', () => {
  const renderCard = (onChange = vi.fn()) =>
    renderInEnglish(<StatusMessengerCard settings={DEFAULT_STATUS_SETTINGS} onChange={onChange} />)

  it('defaults to showing every incident', () => {
    renderCard()
    expect(screen.getByRole('heading', { name: 'Messenger banner' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /All incidents/ }).getAttribute('aria-checked')).toBe(
      'true'
    )
  })

  it('maps tiles to the stored setting', () => {
    const onChange = vi.fn()
    renderCard(onChange)
    fireEvent.click(screen.getByRole('radio', { name: /Major and critical only/ }))
    expect(onChange).toHaveBeenLastCalledWith({ messengerBanner: 'major_critical' })
    fireEvent.click(screen.getByRole('radio', { name: /^Off/ }))
    expect(onChange).toHaveBeenLastCalledWith({ messengerBanner: 'off' })
  })
})
