// @vitest-environment happy-dom
/**
 * The Launcher card's Replies part: three picture tiles for how an unread
 * reply shows while the widget is closed, and the tab title switch, off
 * unless stored on. Both save under the messenger settings and revert when
 * the save fails; picking a style shows a reply in the preview.
 */
import { useState } from 'react'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { mutateAsync } = vi.hoisted(() => ({
  mutateAsync: vi.fn(async (_input: unknown) => ({})),
}))

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return { ...actual, useRouter: () => ({ invalidate: vi.fn() }) }
})

vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync, isPending: false }),
}))

const { ReplyAlertsSection } =
  await import('@/components/admin/settings/widget/reply-alerts-section')

type ReplyAlerts = 'badge' | 'preview' | 'full'
type Config = { messenger?: { replyAlerts?: ReplyAlerts; titleAlerts?: boolean } }

const onPick = vi.fn()

function Harness({ config }: { config: Config }) {
  const [replyAlerts, setReplyAlerts] = useState<ReplyAlerts>(
    config.messenger?.replyAlerts ?? 'preview'
  )
  return (
    <ReplyAlertsSection
      config={config}
      replyAlerts={replyAlerts}
      onReplyAlertsChange={setReplyAlerts}
      onPick={onPick}
    />
  )
}

const renderCard = (config: Config = {}) =>
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <Harness config={config} />
    </IntlProvider>
  )
const tile = (name: string) => screen.getByRole('radio', { name })
const titleSwitch = () => screen.getByRole('switch', { name: 'Show replies in the tab title' })

afterEach(() => {
  mutateAsync.mockReset().mockImplementation(async () => ({}))
  onPick.mockClear()
  document.body.innerHTML = ''
})

describe('ReplyAlertsCard', () => {
  it('offers three picture tiles, with a preview chosen when nothing is stored', () => {
    renderCard()
    expect(screen.getByRole('radiogroup', { name: 'Replies' })).toBeTruthy()
    expect(screen.getByText('How a new reply shows while the widget is closed.')).toBeTruthy()
    for (const name of ['Badge only', 'Preview', 'Full message']) expect(tile(name)).toBeTruthy()
    expect(tile('Preview').getAttribute('aria-checked')).toBe('true')
    const tiles = screen.getAllByRole('radio')
    expect(tiles).toHaveLength(3)
    tiles.forEach((t) => expect(t.querySelector('svg[aria-hidden="true"]')).not.toBeNull())
  })

  it('reflects a stored style', () => {
    renderCard({ messenger: { replyAlerts: 'full' } })
    expect(tile('Full message').getAttribute('aria-checked')).toBe('true')
  })

  it('saves a chosen style under the messenger settings', async () => {
    renderCard()
    fireEvent.click(tile('Badge only'))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ messenger: { replyAlerts: 'badge' } })
    )
    expect(tile('Badge only').getAttribute('aria-checked')).toBe('true')
    expect(onPick).toHaveBeenCalled()
  })

  it('goes back to the stored style when the save fails', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('save failed'))
    renderCard()
    fireEvent.click(tile('Full message'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled())
    await waitFor(() => expect(tile('Preview').getAttribute('aria-checked')).toBe('true'))
  })

  it('takes a second pick during a slow save, and saves the last pick', async () => {
    // The first save is slow: the tiles stay usable while it runs.
    let finishFirst: () => void = () => {}
    mutateAsync.mockImplementationOnce(
      () => new Promise<object>((resolve) => (finishFirst = () => resolve({})))
    )
    renderCard()
    fireEvent.click(tile('Full message'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(tile('Badge only').hasAttribute('data-disabled')).toBe(false)
    fireEvent.click(tile('Badge only'))
    // Shown at once, before the first save answers.
    expect(tile('Badge only').getAttribute('aria-checked')).toBe('true')
    finishFirst()
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenLastCalledWith({ messenger: { replyAlerts: 'badge' } })
    )
    expect(mutateAsync).toHaveBeenCalledTimes(2)
    expect(tile('Badge only').getAttribute('aria-checked')).toBe('true')
  })

  it('saves only the newest of several quick picks once the running save ends', async () => {
    let finishFirst: () => void = () => {}
    mutateAsync.mockImplementationOnce(
      () => new Promise<object>((resolve) => (finishFirst = () => resolve({})))
    )
    renderCard()
    fireEvent.click(tile('Full message'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    fireEvent.click(tile('Badge only'))
    fireEvent.click(tile('Preview'))
    fireEvent.click(tile('Badge only'))
    finishFirst()
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2))
    expect(mutateAsync).toHaveBeenLastCalledWith({ messenger: { replyAlerts: 'badge' } })
    expect(tile('Badge only').getAttribute('aria-checked')).toBe('true')
  })

  it('goes back to the last saved style when a later save fails', async () => {
    renderCard()
    fireEvent.click(tile('Full message'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    mutateAsync.mockRejectedValueOnce(new Error('save failed'))
    fireEvent.click(tile('Badge only'))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2))
    // Full message saved; the failed Badge only goes back to it.
    await waitFor(() => expect(tile('Full message').getAttribute('aria-checked')).toBe('true'))
  })

  it('has the tab title switch off unless stored on, with its helper text', () => {
    renderCard()
    expect(titleSwitch().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('"Alex replied" while the visitor is on another tab.')).toBeTruthy()
    document.body.innerHTML = ''
    renderCard({ messenger: { titleAlerts: true } })
    expect(titleSwitch().getAttribute('aria-checked')).toBe('true')
  })

  it('saves the tab title switch, and reverts when the save fails', async () => {
    renderCard()
    fireEvent.click(titleSwitch())
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ messenger: { titleAlerts: true } })
    )
    expect(titleSwitch().getAttribute('aria-checked')).toBe('true')
    // The switch is disabled until the first save settles; a click before then is ignored.
    await waitFor(() => expect(titleSwitch().hasAttribute('data-disabled')).toBe(false))

    mutateAsync.mockRejectedValueOnce(new Error('save failed'))
    fireEvent.click(titleSwitch())
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(titleSwitch().getAttribute('aria-checked')).toBe('true'))
  })
})
