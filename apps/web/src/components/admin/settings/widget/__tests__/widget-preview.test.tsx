// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "disableIframePageLoading": true, "handleDisabledFileLoadingAsSuccess": true } }
/**
 * <WidgetPreview> — admin widget settings live preview.
 *
 * The preview embeds the real `/widget` app in an iframe and the real SDK
 * launcher (createLauncher) in the fake page:
 *   - The iframe targets /widget with the selected theme forced via ?theme=.
 *   - The launcher button toggles the panel open/closed.
 *   - Panel and launcher share a bottom corner (panel above, button below).
 *   - An optional greeting bubble sits above the closed launcher.
 *   - The widget's own close button messages its host (quackback:close);
 *     the preview honours it like the SDK would, but only from its own origin.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, fireEvent, act } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import { createIntl } from 'react-intl'
import { WidgetPreview } from '../widget-preview'
import { buildPreviewScene, type PreviewMoment } from '../preview-scene'

function sendClose(origin: string) {
  fireEvent(window, new MessageEvent('message', { data: { type: 'quackback:close' }, origin }))
}

function launcher() {
  return screen.getByRole('button', { name: /^(open|close) help/i })
}

describe('WidgetPreview', () => {
  it('is left out of session replays by the element around it, not the frame', () => {
    render(<WidgetPreview position="bottom-right" />)
    const frame = screen.getByTitle('Widget preview')
    expect(frame.parentElement!.closest('.ph-no-capture')).not.toBeNull()
  })

  it('reports theme tokens from the live preview only, once its styles are ready', () => {
    const onPalette = vi.fn()
    render(<WidgetPreview position="bottom-right" onPalette={onPalette} />)
    const frame = screen.getByTitle('Widget preview') as HTMLIFrameElement
    // Iframe navigation is disabled in this DOM. Supply just this frame's
    // document and source, leaving the message checks and CSS reads real.
    const root = document.createElement('div')
    frame.after(root)
    const source = Object.create(window) as Window
    Object.defineProperties(frame, {
      contentDocument: { value: { documentElement: root }, configurable: true },
      contentWindow: { value: source, configurable: true },
    })
    root.style.setProperty('--primary', '#df285b')
    root.style.setProperty('--background', '#ffffff')
    const ready = (source: Window, origin = window.location.origin) => {
      fireEvent(
        window,
        new MessageEvent('message', {
          data: { type: 'quackback:ready' },
          source,
          origin,
        })
      )
    }
    ready(window)
    ready(source, 'https://example.com')
    expect(onPalette).not.toHaveBeenCalled()
    ready(source)
    expect(onPalette).toHaveBeenCalledExactlyOnceWith({ primary: '#df285b', background: '#ffffff' })
  })
  beforeEach(() => {
    try {
      sessionStorage.clear()
      localStorage.clear()
    } catch {
      /* ignore */
    }
  })

  it('embeds the real widget with the selected theme forced', () => {
    render(<WidgetPreview position="bottom-right" theme="dark" />)

    const iframe = screen.getByTitle<HTMLIFrameElement>('Widget preview')
    expect(iframe.getAttribute('src')).toBe('/widget?theme=dark')
  })

  it('uses the real SDK launcher button', () => {
    render(<WidgetPreview position="bottom-right" />)

    const btn = launcher()
    expect(btn.querySelector('svg')).toBeTruthy()
    expect(btn.style.position).toBe('absolute')
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    expect(btn.className).not.toContain('bg-primary')
    expect(btn.style.backgroundColor).toBeTruthy()
  })

  it('turns the real launcher into a pill when a label is set', () => {
    render(<WidgetPreview position="bottom-right" label="Feedback" />)

    expect(launcher().textContent).toContain('Feedback')
    expect(launcher().style.borderRadius).toBe('24px')
  })

  it('toggles the panel via the launcher button', () => {
    render(<WidgetPreview position="bottom-right" />)

    fireEvent.click(launcher())
    expect(screen.queryByTitle('Widget preview')).toBeNull()

    fireEvent.click(launcher())
    expect(screen.getByTitle('Widget preview')).toBeTruthy()
  })

  it('closes the panel when the widget posts quackback:close from our origin', () => {
    render(<WidgetPreview position="bottom-right" />)

    sendClose(window.location.origin)
    expect(screen.queryByTitle('Widget preview')).toBeNull()
  })

  it("shows no What's new card: the preview cannot open an entry", () => {
    render(<WidgetPreview position="bottom-right" />)
    fireEvent.click(launcher())
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: window.location.origin,
        data: {
          type: 'quackback:whats-new',
          whatsNew: {
            count: 1,
            entry: {
              id: 'changelog_1',
              title: 'Faster search',
              excerpt: 'Search is faster.',
              publishedAt: '2026-11-20T10:00:00.000Z',
              date: 'Nov 20, 2026',
            },
            strings: {
              pill: '1 new update',
              action: "See what's new",
              dismiss: 'Dismiss',
              label: "What's new",
            },
          },
        },
      })
    )
    expect(document.querySelector('[data-quackback-whats-new]')).toBeNull()
  })

  it('ignores quackback:close from foreign origins', () => {
    render(<WidgetPreview position="bottom-right" />)

    sendClose('https://evil.example')
    expect(screen.getByTitle('Widget preview')).toBeTruthy()
  })

  it('places the launcher on the configured side', () => {
    render(<WidgetPreview position="bottom-left" />)

    expect(launcher().style.left).toBe('0px')
    expect(launcher().style.right).toBe('')
  })

  it('stacks the open panel above the launcher in the same corner', () => {
    render(<WidgetPreview position="bottom-right" />)

    const panel = screen.getByTitle('Widget preview').parentElement
    const btn = launcher()
    expect(panel?.className).toContain('bottom-[88px]')
    expect(btn.style.bottom).toBe('0px')
    expect(btn.style.right).toBe('0px')
    expect(panel?.parentElement?.className).toContain('w-[400px]')
    expect(panel?.parentElement?.parentElement?.className).toContain('items-center')
    expect(panel?.parentElement?.parentElement?.className).toContain('justify-center')
  })

  it('shows the launcher greeting bubble while the panel is closed', () => {
    render(<WidgetPreview position="bottom-right" greeting="Need a hand?" />)

    const bubble = () => screen.getByText('Need a hand?').parentElement
    expect(bubble()?.style.display).toBe('none')
    fireEvent.click(launcher())
    expect(bubble()?.style.display).toBe('flex')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(bubble()?.style.display).toBe('none')
  })

  it('opens the panel when the greeting bubble is clicked', () => {
    render(<WidgetPreview position="bottom-right" greeting="Hi there" />)

    fireEvent.click(launcher())
    expect(screen.queryByTitle('Widget preview')).toBeNull()

    fireEvent.click(screen.getByText('Hi there'))
    expect(screen.getByTitle('Widget preview')).toBeTruthy()
    expect(screen.getByText('Hi there').parentElement?.style.display).toBe('none')
  })

  it('places the greeting bubble on the same side as the launcher', () => {
    render(<WidgetPreview position="bottom-left" greeting="Hello" />)

    fireEvent.click(launcher())
    expect(screen.getByText('Hello').parentElement?.style.left).toBe('0px')
  })

  it('does not persist greeting dismiss to the host-page keys', () => {
    render(<WidgetPreview position="bottom-right" greeting="Need a hand?" />)
    fireEvent.click(launcher())
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(sessionStorage.getItem('quackback:launcher-greeting-dismissed')).toBeNull()
    expect(localStorage.getItem('quackback:launcher-greeting-dismissed-at')).toBeNull()
  })

  it("ignores the frame's unread counts, which are the admin's own", () => {
    render(<WidgetPreview position="bottom-right" />)
    fireEvent.click(launcher())
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'quackback:unread', count: 3, messages: 2, changelog: 1, tickets: 0 },
      })
    )
    expect(launcher().getAttribute('aria-label')).toBe('Open help')
  })

  describe('with a scene', () => {
    const intl = createIntl({ locale: 'en', defaultLocale: 'en' })
    const scene = (
      moment: PreviewMoment,
      opts: { replyAlerts?: 'badge' | 'preview' | 'full'; updates?: 'card' | 'dot' } = {}
    ) =>
      buildPreviewScene(intl, {
        moment,
        greeting: 'Need a hand?',
        replyAlerts: opts.replyAlerts ?? 'preview',
        updates: opts.updates ?? 'card',
        teamName: 'Acme',
        now: new Date('2026-11-28T12:00:00.000Z'),
      })
    const replyCard = () => document.querySelector<HTMLElement>('[data-quackback-reply-preview]')
    const whatsNewCard = () => document.querySelector<HTMLElement>('[data-quackback-whats-new]')
    const shown = (el: HTMLElement | null) => !!el && el.style.display !== 'none'
    const bubble = () => screen.getByText('Need a hand?').parentElement

    async function flush() {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
    }

    it('shows the greeting for the Greeting moment', async () => {
      render(<WidgetPreview position="bottom-right" open={false} scene={scene('greeting')} />)
      await flush()
      expect(bubble()?.style.display).toBe('flex')
      expect(launcher().getAttribute('aria-label')).toBe('Open help')
    })

    it('shows the sample reply card and a count of one for the Reply moment', async () => {
      render(<WidgetPreview position="bottom-right" open={false} scene={scene('reply')} />)
      await flush()
      expect(shown(replyCard())).toBe(true)
      expect(replyCard()?.textContent).toContain('Alex from Acme')
      expect(launcher().getAttribute('aria-label')).toBe('Open help, 1 unread')
    })

    it('shows only the count for a badge only reply', async () => {
      render(
        <WidgetPreview
          position="bottom-right"
          open={false}
          scene={scene('reply', { replyAlerts: 'badge' })}
        />
      )
      await flush()
      expect(shown(replyCard())).toBe(false)
      expect(launcher().getAttribute('aria-label')).toBe('Open help, 1 unread')
    })

    it("shows the What's new card for Card and the dot alone for Dot", async () => {
      const { rerender } = render(
        <WidgetPreview position="bottom-right" open={false} scene={scene('update')} />
      )
      await flush()
      expect(shown(whatsNewCard())).toBe(true)
      expect(whatsNewCard()?.textContent).toContain('Your next update')

      rerender(
        <WidgetPreview
          position="bottom-right"
          open={false}
          scene={scene('update', { updates: 'dot' })}
        />
      )
      await flush()
      expect(shown(whatsNewCard())).toBe(false)
      expect(launcher().getAttribute('aria-label')).toBe('Open help, new updates')
    })

    it('draws the cards dark with the Dark preview, and white again in light', async () => {
      const white = /^(#ffffff|rgb\(255, 255, 255\))$/
      const { rerender } = render(
        <WidgetPreview position="bottom-right" open={false} theme="dark" scene={scene('reply')} />
      )
      await flush()
      expect(shown(replyCard())).toBe(true)
      expect(replyCard()?.style.backgroundColor).not.toMatch(white)

      rerender(
        <WidgetPreview position="bottom-right" open={false} theme="dark" scene={scene('update')} />
      )
      await flush()
      expect(whatsNewCard()?.style.backgroundColor).not.toMatch(white)

      rerender(
        <WidgetPreview position="bottom-right" open={false} theme="light" scene={scene('update')} />
      )
      await flush()
      expect(whatsNewCard()?.style.backgroundColor).toMatch(white)
    })

    it('shows one card at a time when the moment changes', async () => {
      const { rerender } = render(
        <WidgetPreview position="bottom-right" open={false} scene={scene('reply')} />
      )
      await flush()
      rerender(<WidgetPreview position="bottom-right" open={false} scene={scene('greeting')} />)
      await flush()
      expect(shown(replyCard())).toBe(false)
      expect(bubble()?.style.display).toBe('flex')
      expect(launcher().getAttribute('aria-label')).toBe('Open help')
    })

    it('shows a dismissed card again when its moment is picked again', async () => {
      const update = scene('update')
      const { rerender } = render(
        <WidgetPreview position="bottom-right" open={false} scene={update} sceneKey={1} />
      )
      await flush()
      fireEvent.click(whatsNewCard()!.querySelector('button[aria-label="Dismiss"]')!)
      await flush()
      expect(shown(whatsNewCard())).toBe(false)
      rerender(<WidgetPreview position="bottom-right" open={false} scene={update} sceneKey={2} />)
      await flush()
      expect(shown(whatsNewCard())).toBe(true)
    })

    it('shows the greeting again after a card was dismissed', async () => {
      const { rerender } = render(
        <WidgetPreview position="bottom-right" open={false} scene={scene('update')} />
      )
      await flush()
      fireEvent.click(whatsNewCard()!.querySelector('button[aria-label="Dismiss"]')!)
      rerender(<WidgetPreview position="bottom-right" open={false} scene={scene('greeting')} />)
      await flush()
      expect(bubble()?.style.display).toBe('flex')
    })

    it("ignores the frame's unread counts, which are the admin's own", async () => {
      render(<WidgetPreview position="bottom-right" open={false} scene={scene('greeting')} />)
      await flush()
      fireEvent(
        window,
        new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: 'quackback:unread', count: 3, changelog: 1 },
        })
      )
      expect(launcher().getAttribute('aria-label')).toBe('Open help')
    })

    it('reports the launcher click as a request to open', () => {
      const changes: boolean[] = []
      render(
        <WidgetPreview
          position="bottom-right"
          open={false}
          onOpenChange={(next) => changes.push(next)}
          scene={scene('greeting')}
        />
      )
      expect(screen.queryByTitle('Widget preview')).toBeNull()
      fireEvent.click(launcher())
      expect(changes).toEqual([true])
    })
  })
})
