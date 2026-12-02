// @vitest-environment happy-dom
/**
 * The preview's Light/Dark switch shows only what visitors can get: a theme
 * with one mode pins the switch to it, disables the other side, and says why.
 */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { routeContext } = vi.hoisted(() => ({
  routeContext: { settings: { brandingConfig: {} as { themeMode?: string } } },
}))

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useHydrated: () => true,
    useRouter: () => ({ invalidate: vi.fn() }),
    useRouteContext: (opts?: { select?: (context: never) => unknown }) =>
      opts?.select ? opts.select(routeContext as never) : routeContext,
    useChildMatches: () => [],
    Outlet: () => null,
    Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  }
})

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark' }) }))

vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUploadWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

vi.mock('@/components/admin/settings/widget/widget-preview', () => ({
  WidgetPreview: ({ theme }: { theme: string }) => (
    <div data-testid="widget-preview" data-theme={theme} />
  ),
}))

const { WidgetPreviewColumn } =
  await import('@/components/admin/settings/widget/widget-settings-page')

function renderColumn(themeMode?: string) {
  routeContext.settings.brandingConfig = themeMode ? { themeMode } : {}
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <WidgetPreviewColumn
        position="bottom-right"
        greeting=""
        refreshKey="k"
        open
        onOpenChange={() => {}}
        moments={['greeting']}
        moment="greeting"
        replay={0}
        onMomentChange={() => {}}
        replyAlerts="preview"
        updates="dot"
      />
    </IntlProvider>
  )
}

const previewTheme = () => screen.getByTestId('widget-preview').getAttribute('data-theme')
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

afterEach(cleanup)

describe('widget preview theme switch', () => {
  it('offers both themes when visitors choose their own', () => {
    renderColumn('user')
    expect(button('Light').disabled).toBe(false)
    expect(button('Dark').disabled).toBe(false)
    expect(previewTheme()).toBe('dark')
    fireEvent.click(button('Light'))
    expect(previewTheme()).toBe('light')
    expect(screen.queryByText(/only/)).toBeNull()
  })

  it('pins a light only theme to light, even for an admin in dark mode', () => {
    renderColumn('light')
    expect(previewTheme()).toBe('light')
    const dark = button('Dark')
    expect(dark.disabled).toBe(true)
    expect(button('Light').disabled).toBe(false)
    const note = document.getElementById(dark.getAttribute('aria-describedby') ?? '')
    expect(note?.textContent).toBe('Your theme is light only')
  })

  it('pins a dark only theme to dark', () => {
    renderColumn('dark')
    expect(previewTheme()).toBe('dark')
    const light = button('Light')
    expect(light.disabled).toBe(true)
    const note = document.getElementById(light.getAttribute('aria-describedby') ?? '')
    expect(note?.textContent).toBe('Your theme is dark only')
  })
})
