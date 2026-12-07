// @vitest-environment happy-dom
/**
 * The Launcher card: the button, its greeting, how replies show, and whether
 * new updates show as a card or a dot. The New updates tiles save the
 * changelog's launcher setting, revert on a failed save, and wait for the
 * Changelog tab. Each control brings its moment into the preview.
 */
import { useState, type ReactNode } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { mutateAsync } = vi.hoisted(() => ({
  mutateAsync: vi.fn(async (_input: unknown) => ({})),
}))

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useRouter: () => ({ invalidate: vi.fn() }),
    Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  }
})

vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync, isPending: false }),
  useUploadWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

const { LauncherCard } = await import('@/components/admin/settings/widget/launcher-card')
const { TabsCard } = await import('@/components/admin/settings/widget/widget-settings-page')

type Props = Parameters<typeof LauncherCard>[0]

function Harness({
  initialUpdates = 'dot',
  ...overrides
}: Partial<Props> & { initialUpdates?: 'card' | 'dot' }) {
  const [updates, setUpdates] = useState<'card' | 'dot'>(initialUpdates)
  const [replyAlerts, setReplyAlerts] = useState<'badge' | 'preview' | 'full'>('preview')
  return (
    <LauncherCard
      config={{}}
      position="bottom-right"
      onPositionChange={vi.fn()}
      launcherLabel=""
      onLabelChange={vi.fn()}
      launcherGreeting=""
      onGreetingChange={vi.fn()}
      showReplies={false}
      replyAlerts={replyAlerts}
      onReplyAlertsChange={setReplyAlerts}
      showUpdates
      changelogTabOn
      updates={updates}
      onUpdatesChange={setUpdates}
      onFocusMoment={vi.fn()}
      onClosePreview={vi.fn()}
      {...overrides}
    />
  )
}

function renderCard(props: Partial<Props> & { initialUpdates?: 'card' | 'dot' } = {}) {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <Harness {...props} />
    </IntlProvider>
  )
}

const tile = (name: string) => screen.getByRole('radio', { name })
const OFF_NOTE = 'Turn on the Changelog tab to use this.'
const RULE =
  "Shows for updates published after a visitor's first visit, until they open or dismiss it."

afterEach(() => {
  mutateAsync.mockReset().mockImplementation(async () => ({}))
  document.body.innerHTML = ''
})

describe('LauncherCard', () => {
  it('has the button fields and the greeting help', () => {
    renderCard()
    expect(screen.getByText('Launcher')).toBeTruthy()
    expect(screen.getByText('The button on your site and what shows above it.')).toBeTruthy()
    expect(screen.getByLabelText('Button label')).toBeTruthy()
    expect(screen.getByLabelText('Launcher greeting')).toBeTruthy()
    expect(
      screen.getByText('Shows after a few seconds, not on phones. Leave blank for none.')
    ).toBeTruthy()
  })

  it('offers Dot and Card for new updates, Dot when nothing is stored', () => {
    renderCard()
    expect(screen.getByRole('radiogroup', { name: 'New updates' })).toBeTruthy()
    expect(tile('Dot').getAttribute('aria-checked')).toBe('true')
    expect(tile('Card').getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByText(RULE)).toBeNull()
    const link = screen.getByRole('link', { name: 'Choose per update' })
    expect(link.getAttribute('href')).toBe('/admin/changelog')
  })

  it('saves Card as the changelog launcher setting and shows its rule', async () => {
    renderCard()
    fireEvent.click(tile('Card'))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ changelog: { announceOnLauncher: true } })
    )
    expect(tile('Card').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(RULE)).toBeTruthy()
  })

  it('saves Dot as off', async () => {
    renderCard({ initialUpdates: 'card' })
    fireEvent.click(tile('Dot'))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ changelog: { announceOnLauncher: false } })
    )
  })

  it('goes back to the stored choice when the save fails', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('save failed'))
    renderCard()
    fireEvent.click(tile('Card'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled())
    await waitFor(() => expect(tile('Dot').getAttribute('aria-checked')).toBe('true'))
  })

  it('still saves Card while a greeting save is pending', async () => {
    let finishGreeting = () => {}
    mutateAsync.mockImplementationOnce(
      () => new Promise((resolve) => (finishGreeting = () => resolve({})))
    )
    // The stored greeting differs from the field, so leaving the field saves it.
    renderCard({ config: { launcherGreeting: 'Need a hand?' } })
    fireEvent.blur(screen.getByLabelText('Launcher greeting'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ launcherGreeting: '' }))
    expect(tile('Card').hasAttribute('data-disabled')).toBe(false)
    fireEvent.click(tile('Card'))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ changelog: { announceOnLauncher: true } })
    )
    expect(tile('Card').getAttribute('aria-checked')).toBe('true')
    finishGreeting()
  })

  it('takes a second pick while Card is still saving, and saves the last pick', async () => {
    let finishFirst: () => void = () => {}
    mutateAsync.mockImplementationOnce(
      () => new Promise<object>((resolve) => (finishFirst = () => resolve({})))
    )
    renderCard()
    fireEvent.click(tile('Card'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(tile('Dot').hasAttribute('data-disabled')).toBe(false)
    fireEvent.click(tile('Dot'))
    expect(tile('Dot').getAttribute('aria-checked')).toBe('true')
    finishFirst()
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenLastCalledWith({ changelog: { announceOnLauncher: false } })
    )
    expect(mutateAsync).toHaveBeenCalledTimes(2)
    expect(tile('Dot').getAttribute('aria-checked')).toBe('true')
  })

  it('goes back to the last saved choice when a later save fails', async () => {
    renderCard()
    fireEvent.click(tile('Card'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    mutateAsync.mockRejectedValueOnce(new Error('save failed'))
    fireEvent.click(tile('Dot'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(tile('Card').getAttribute('aria-checked')).toBe('true'))
  })

  it('disables the tiles and says why while the Changelog tab is off', () => {
    renderCard({ changelogTabOn: false })
    const group = screen.getByRole('radiogroup', { name: 'New updates' })
    expect(screen.getByText(OFF_NOTE)).toBeTruthy()
    for (const name of ['Dot', 'Card']) expect(tile(name).hasAttribute('data-disabled')).toBe(true)
    const note = document.getElementById(group.getAttribute('aria-describedby') ?? '')
    expect(note?.textContent).toBe(OFF_NOTE)
    fireEvent.click(tile('Card'))
    expect(mutateAsync).not.toHaveBeenCalled()
  })

  it('leaves out New updates without the changelog product, and Replies without support', () => {
    renderCard({ showUpdates: false })
    expect(screen.queryByText('New updates')).toBeNull()
    expect(screen.queryByText('Replies')).toBeNull()
  })

  it('holds the reply tiles and the tab title switch under Replies', async () => {
    renderCard({ showReplies: true })
    expect(await screen.findByRole('radiogroup', { name: 'Replies' })).toBeTruthy()
    for (const name of ['Badge only', 'Preview', 'Full message']) expect(tile(name)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Show replies in the tab title' })).toBeTruthy()
  })

  it('brings each moment into the preview', async () => {
    const onFocusMoment = vi.fn()
    renderCard({ showReplies: true, onFocusMoment })
    fireEvent.focus(screen.getByLabelText('Launcher greeting'))
    expect(onFocusMoment).toHaveBeenLastCalledWith('greeting')
    fireEvent.click(await screen.findByRole('radio', { name: 'Badge only' }))
    expect(onFocusMoment).toHaveBeenLastCalledWith('reply')
    fireEvent.click(tile('Card'))
    expect(onFocusMoment).toHaveBeenLastCalledWith('update')
    fireEvent.click(tile('Dot'))
    expect(onFocusMoment).toHaveBeenLastCalledWith('update')
  })
})

describe('TabsCard', () => {
  it('no longer holds the launcher announcement switch', () => {
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <TabsCard
          config={{ tabs: { feedback: true, changelog: true } }}
          boards={[]}
          helpCenterFlagEnabled={false}
          supportInboxFlagEnabled={false}
          feedbackFlagEnabled
          changelogFlagEnabled
          supportTicketsFlagEnabled={false}
        />
      </IntlProvider>
    )
    expect(screen.queryByRole('switch', { name: /launcher/i })).toBeNull()
    expect(screen.getAllByRole('switch')).toHaveLength(3)
  })
})
