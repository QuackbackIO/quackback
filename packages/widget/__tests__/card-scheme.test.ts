// @vitest-environment happy-dom
/**
 * Light and dark cards above the closed launcher: the greeting bubble, the
 * What's new card and the reply preview follow the same light or dark choice
 * as the launcher's colours, a light theme keeps the white cards it always
 * had, and a theme that follows the visitor switches with their system.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createLauncher } from '../src/core/launcher'
import { createReplyPreviewCard, type ReplyPreview } from '../src/core/reply-preview-card'
import { createSDK } from '../src/core/sdk'
import { cardPalette } from '../src/core/card-palette'
import type { WhatsNew } from '../src/core/whats-new-card'

const ORIGIN = 'https://feedback.acme.com'

const reply: ReplyPreview = {
  conversationId: 'conversation_1',
  author: { name: 'Alex Kim', firstName: 'Alex', avatarUrl: null },
  teamName: 'Acme',
  messages: [{ id: 'm1', text: 'Fixed now.', createdAt: '2026-11-20T10:00:00.000Z' }],
  recent: [],
  count: 1,
  card: true,
  full: false,
  title: null,
  strings: {
    header: 'Alex from Acme',
    replyTo: 'Reply to Alex…',
    newReplies: '1 new reply',
    dismiss: 'Dismiss',
    label: 'New reply from Alex',
    announce: 'New reply from Alex',
  },
}

const whatsNew: WhatsNew = {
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
}

const greetingEl = () => document.querySelector('[data-quackback-greeting]') as HTMLElement
const whatsNewEl = () => document.querySelector('[data-quackback-whats-new]') as HTMLElement
const replyEl = () => document.querySelector('[data-quackback-reply-preview]') as HTMLElement
const replyField = () => replyEl().querySelector('[data-reply-field]') as HTMLElement
const excerptEl = () => whatsNewEl().querySelector('[data-whats-new-excerpt]') as HTMLElement

const LIGHT = cardPalette('light')
const DARK = cardPalette('dark')

describe('card palette', () => {
  it('keeps the white cards for light', () => {
    expect(LIGHT.surface).toBe('#ffffff')
    expect(LIGHT.ink).toBe('#111827')
  })
  it('draws dark cards with light words', () => {
    expect(DARK.surface).not.toBe('#ffffff')
    expect(DARK.ink).not.toBe(LIGHT.ink)
    expect(DARK.muted).not.toBe(LIGHT.muted)
  })
})

describe('launcher cards in light and dark', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
  })

  function launcher() {
    const l = createLauncher({
      placement: 'right',
      onClick: () => {},
      greetingDelayMs: 0,
      replyCard: createReplyPreviewCard,
    })
    l.reveal()
    return l
  }

  it('starts light, exactly as before', () => {
    const l = launcher()
    l.setGreeting('Need a hand?')
    expect(greetingEl().style.backgroundColor).toBe('#ffffff')
    expect(greetingEl().style.color).toBe('#111827')
    l.setWhatsNew(whatsNew)
    expect(whatsNewEl().style.backgroundColor).toBe('#ffffff')
    expect(whatsNewEl().style.color).toBe('#111827')
    expect(excerptEl().style.color).toBe('#4b5563')
    l.setReplyPreview(reply)
    expect(replyEl().style.backgroundColor).toBe('#ffffff')
  })

  it('paints the greeting dark and back', () => {
    const l = launcher()
    l.setGreeting('Need a hand?')
    l.setScheme('dark')
    expect(greetingEl().style.backgroundColor).toBe(DARK.surface)
    expect(greetingEl().style.color).toBe(DARK.ink)
    l.setScheme('light')
    expect(greetingEl().style.backgroundColor).toBe('#ffffff')
    expect(greetingEl().style.color).toBe('#111827')
  })

  it('paints the What’s new card dark, including one made after the switch', () => {
    const l = launcher()
    l.setScheme('dark')
    l.setWhatsNew(whatsNew)
    expect(whatsNewEl().style.backgroundColor).toBe(DARK.surface)
    expect(whatsNewEl().style.color).toBe(DARK.ink)
    expect(excerptEl().style.color).toBe(DARK.text)
    expect(whatsNewEl().style.boxShadow).toBe(DARK.shadow)
    l.setScheme('light')
    expect(whatsNewEl().style.backgroundColor).toBe('#ffffff')
    expect(excerptEl().style.color).toBe('#4b5563')
  })

  it('paints the reply preview dark, field and divider too', () => {
    const l = launcher()
    l.setReplyPreview(reply)
    l.setScheme('dark')
    expect(replyEl().style.backgroundColor).toBe(DARK.surface)
    expect(replyEl().style.color).toBe(DARK.ink)
    expect(replyField().style.backgroundColor).toBe(DARK.field)
    expect(replyField().style.color).toBe(DARK.muted)
    const foot = replyEl().querySelector('[data-reply-footer]') as HTMLElement
    expect(foot.style.borderTop.replace(/\s/g, '')).toContain(DARK.border)
    l.setScheme('light')
    expect(replyEl().style.backgroundColor).toBe('#ffffff')
  })

  it('keeps a readable new-replies count on dark, where the brand colour may vanish', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('max-width:639px'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    )
    const l = launcher()
    l.setColors({ backgroundColor: '#000000', foregroundColor: '#ffffff' })
    l.setReplyPreview({
      ...reply,
      count: 3,
      strings: { ...reply.strings, newReplies: '3 new replies' },
    })
    const count = () =>
      Array.from(replyEl().querySelectorAll('[data-reply-header] span')).find(
        (s) => s.textContent === '3 new replies'
      ) as HTMLElement
    expect(count().style.color).toBe('#000000')
    l.setScheme('dark')
    expect(count().style.color).toBe(DARK.ink)
    vi.unstubAllGlobals()
  })
})

describe('sdk picks light or dark like the panel', () => {
  let schemeListeners: Array<() => void> = []
  let prefersDark = false

  beforeEach(() => {
    document.body.innerHTML = ''
    document.head.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    schemeListeners = []
    prefersDark = false
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        get matches() {
          return q.includes('prefers-color-scheme: dark') ? prefersDark : false
        },
        addEventListener: (_: string, fn: () => void) => {
          if (q.includes('prefers-color-scheme')) schemeListeners.push(fn)
        },
        removeEventListener: (_: string, fn: () => void) => {
          schemeListeners = schemeListeners.filter((f) => f !== fn)
        },
      }))
    )
    vi.stubGlobal(
      'requestIdleCallback',
      vi.fn((cb: () => void) => {
        cb()
        return 1
      })
    )
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (window as { __QUACKBACK_CONFIG__?: unknown }).__QUACKBACK_CONFIG__
  })

  const theme = {
    lightPrimary: '#ff0000',
    lightPrimaryForeground: '#ffffff',
    darkPrimary: '#00ff00',
    darkPrimaryForeground: '#000000',
  }
  const btn = () => document.querySelector('button[aria-label^="Open help"]') as HTMLButtonElement

  function init(themeMode: 'light' | 'dark' | 'user') {
    window.__QUACKBACK_CONFIG__ = { theme: { ...theme, themeMode }, launcherGreeting: 'Hi there' }
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    return sdk
  }

  it('a light-only theme stays light on a dark system', () => {
    prefersDark = true
    init('light')
    expect(btn().style.backgroundColor).toBe('#ff0000')
    expect(greetingEl().style.backgroundColor).toBe('#ffffff')
  })

  it('a dark-only theme is dark on a light system', () => {
    init('dark')
    expect(btn().style.backgroundColor).toBe('#00ff00')
    expect(greetingEl().style.backgroundColor).toBe(DARK.surface)
  })

  it('a theme that follows the visitor switches live with their system', () => {
    prefersDark = true
    const sdk = init('user')
    expect(greetingEl().style.backgroundColor).toBe(DARK.surface)
    expect(btn().style.backgroundColor).toBe('#00ff00')
    prefersDark = false
    schemeListeners.forEach((fn) => fn())
    expect(greetingEl().style.backgroundColor).toBe('#ffffff')
    expect(btn().style.backgroundColor).toBe('#ff0000')
    sdk.dispatch('destroy')
    expect(schemeListeners).toHaveLength(0)
  })
})
