// @vitest-environment happy-dom
/**
 * The preview's theme button shows only what visitors can get: a theme with
 * one mode pins the preview to it and offers no button at all.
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
        moment="greeting"
        replay={0}
        replyAlerts="preview"
        updates="dot"
        teamName="Acme"
      />
    </IntlProvider>
  )
}

const previewTheme = () => screen.getByTestId('widget-preview').getAttribute('data-theme')
const themeButton = () => screen.queryByRole('button', { name: 'Dark preview' })

afterEach(cleanup)

describe('widget preview theme button', () => {
  it('switches between both themes when visitors choose their own', () => {
    renderColumn('user')
    expect(previewTheme()).toBe('dark')
    const toggle = themeButton()!
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle)
    expect(previewTheme()).toBe('light')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(previewTheme()).toBe('dark')
  })

  it('looks different on and off: filled with a solid moon while dark is on', () => {
    renderColumn('user')
    const toggle = themeButton()!
    const icon = () => toggle.querySelector('svg')?.getAttribute('data-icon')
    expect(toggle.className).toContain('bg-foreground')
    expect(icon()).toBe('moon-solid')
    fireEvent.click(toggle)
    expect(toggle.className).not.toContain('bg-foreground')
    expect(icon()).toBe('moon-outline')
  })

  it('pins a light only theme to light with no button, even for an admin in dark mode', () => {
    renderColumn('light')
    expect(previewTheme()).toBe('light')
    expect(themeButton()).toBeNull()
    expect(screen.queryByText(/only/)).toBeNull()
  })

  it('pins a dark only theme to dark with no button', () => {
    renderColumn('dark')
    expect(previewTheme()).toBe('dark')
    expect(themeButton()).toBeNull()
  })

  it('has no state controls or caption above or below the preview', () => {
    renderColumn('user')
    for (const name of ['Open', 'Closed', 'Greeting', 'Reply', 'Update', 'Light', 'Dark']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByText(/One shows at a time/)).toBeNull()
  })
})
