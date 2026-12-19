// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import { IntlProvider } from 'react-intl'
import { describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useRouter: () => ({ invalidate: vi.fn() }),
    Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  }
})

const mutateAsync = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync }),
}))

const { TabsCard, VisitorTrackingCard } =
  await import('@/components/admin/settings/widget/widget-settings-page')
const { LauncherCard } = await import('@/components/admin/settings/widget/launcher-card')

const config = {
  tabs: {
    home: true,
    messenger: true,
    tickets: true,
    feedback: true,
    changelog: true,
    help: true,
  },
}

function renderTabs(
  flags: {
    helpCenterFlagEnabled?: boolean
    supportInboxFlagEnabled?: boolean
    feedbackFlagEnabled?: boolean
    changelogFlagEnabled?: boolean
    supportTicketsFlagEnabled?: boolean
    config?: { helpSearchPlaceholder?: string; tabs?: typeof config.tabs }
  } = {}
) {
  return render(
    <TabsCard
      config={{ ...config, ...flags.config }}
      boards={[]}
      helpCenterFlagEnabled={flags.helpCenterFlagEnabled ?? false}
      supportInboxFlagEnabled={flags.supportInboxFlagEnabled ?? true}
      feedbackFlagEnabled={flags.feedbackFlagEnabled ?? true}
      changelogFlagEnabled={flags.changelogFlagEnabled ?? true}
      supportTicketsFlagEnabled={flags.supportTicketsFlagEnabled ?? false}
    />
  )
}

describe('Widget Tabs card', () => {
  it('lists Messages, Feedback, and Changelog when Support Inbox and those products are on', () => {
    renderTabs()
    expect(screen.getByRole('switch', { name: 'Messages tab' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Feedback tab' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Changelog tab' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Tickets tab' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Help tab' })).not.toBeInTheDocument()
  })

  it('hides Messages when Support Inbox is off', () => {
    renderTabs({ supportInboxFlagEnabled: false })
    expect(screen.queryByRole('switch', { name: 'Messages tab' })).not.toBeInTheDocument()
  })

  it('shows Tickets only while the tickets product is on', () => {
    renderTabs({ supportTicketsFlagEnabled: true })
    expect(screen.getByRole('switch', { name: 'Tickets tab' })).toBeInTheDocument()
  })

  it('hides Changelog when that product is off', () => {
    renderTabs({ changelogFlagEnabled: false })
    expect(screen.getByRole('switch', { name: 'Feedback tab' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Changelog tab' })).not.toBeInTheDocument()
  })

  it('shows Help only while the help product is on', () => {
    renderTabs({ helpCenterFlagEnabled: true })
    expect(screen.getByRole('switch', { name: 'Help tab' })).toBeInTheDocument()
  })

  it('offers the help search placeholder only while the Help tab is on', () => {
    renderTabs({ helpCenterFlagEnabled: true, config: { helpSearchPlaceholder: 'Search help…' } })
    expect(screen.getByLabelText('Help search placeholder')).toHaveValue('Search help…')
  })

  it('hides the help search placeholder when the Help tab is off', () => {
    renderTabs({ helpCenterFlagEnabled: true, config: { tabs: { ...config.tabs, help: false } } })
    expect(screen.queryByLabelText('Help search placeholder')).not.toBeInTheDocument()
  })

  it('saves the trimmed help search placeholder on blur', () => {
    mutateAsync.mockReset().mockResolvedValue({})
    renderTabs({ helpCenterFlagEnabled: true })
    const input = screen.getByLabelText('Help search placeholder')
    fireEvent.change(input, { target: { value: '  Search help…  ' } })
    fireEvent.blur(input)
    expect(mutateAsync).toHaveBeenCalledWith({ helpSearchPlaceholder: 'Search help…' })
  })

  it('keeps launcher chrome out of the Tabs card', () => {
    renderTabs()
    expect(screen.queryByLabelText('Launcher greeting')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Button label')).not.toBeInTheDocument()
  })
})

describe('Widget Launcher card', () => {
  it('exposes launcher chrome fields separately from the Home greeting', () => {
    render(
      <IntlProvider locale="en" messages={en}>
        <LauncherCard
          config={{}}
          position="bottom-right"
          onPositionChange={vi.fn()}
          launcherLabel=""
          onLabelChange={vi.fn()}
          launcherGreeting=""
          onGreetingChange={vi.fn()}
          showReplies={false}
          replyAlerts="preview"
          onReplyAlertsChange={vi.fn()}
          showUpdates={false}
          changelogTabOn
          updates="dot"
          onUpdatesChange={vi.fn()}
          onFocusMoment={vi.fn()}
          onClosePreview={vi.fn()}
        />
      </IntlProvider>
    )
    expect(screen.getByLabelText('Launcher greeting')).toBeInTheDocument()
    expect(screen.getByLabelText('Button label')).toBeInTheDocument()
    expect(screen.getByText('Button position')).toBeInTheDocument()
  })
})

describe('Widget Visitor tracking card', () => {
  function renderVisitorTracking(config: {
    visitorAnalytics?: boolean
    visitorDeviceTracking?: boolean
  }) {
    return render(
      <IntlProvider locale="en" messages={en}>
        <VisitorTrackingCard config={config} />
      </IntlProvider>
    )
  }

  it('shows both switches on for a workspace with no stored choice', () => {
    renderVisitorTracking({})
    expect(screen.getByRole('switch', { name: 'Count page views on your site' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Remember returning visitors' })).toBeChecked()
  })

  it('reflects stored choices', () => {
    renderVisitorTracking({ visitorAnalytics: true, visitorDeviceTracking: false })
    expect(screen.getByRole('switch', { name: 'Count page views on your site' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Remember returning visitors' })).not.toBeChecked()
  })

  it('disables the device switch while page views are off', () => {
    renderVisitorTracking({ visitorAnalytics: false, visitorDeviceTracking: true })
    expect(screen.getByRole('switch', { name: 'Count page views on your site' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Remember returning visitors' })).toBeDisabled()
  })

  it('explains the device id and the SDK consent option in one line', () => {
    renderVisitorTracking({})
    expect(screen.getByText(/Stores a device id in the visitor's browser\./)).toBeInTheDocument()
    expect(screen.getByText(/tracking: false/)).toBeInTheDocument()
  })
})
