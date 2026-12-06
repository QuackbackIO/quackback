// @vitest-environment happy-dom
/**
 * The launcher unread badge (Phase 7 unified unread): driven by the iframe's
 * quackback:unread messages, it shows a count only while the widget is CLOSED
 * (an alert on the close icon, or on an already-read open widget, is noise).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createLauncher, type LauncherOptions } from '../src/core/launcher'

const badgeOf = (el: HTMLButtonElement) => el.lastElementChild as HTMLElement

function make(locale?: string, extra: Partial<LauncherOptions> = {}) {
  const l = createLauncher({
    placement: 'right',
    onClick: () => {},
    locale,
    greetingDelayMs: 0,
    ...extra,
  })
  // Cards above the button wait for it to be revealed.
  l.reveal()
  return l
}

describe('launcher unread badge', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('is hidden by default', () => {
    expect(badgeOf(make().el).style.display).toBe('none')
  })

  it('shows the count when unread while closed', () => {
    const l = make()
    l.setUnread(3)
    const badge = badgeOf(l.el)
    expect(badge.style.display).toBe('flex')
    expect(badge.textContent).toBe('3')
  })

  it('caps the display at 9+', () => {
    const l = make()
    l.setUnread(42)
    expect(badgeOf(l.el).textContent).toBe('9+')
  })

  it('hides again when unread returns to 0', () => {
    const l = make()
    l.setUnread(5)
    l.setUnread(0)
    expect(badgeOf(l.el).style.display).toBe('none')
  })

  it('hides while the widget is open, and returns on close', () => {
    const l = make()
    l.setUnread(4)
    l.setOpen(true)
    expect(badgeOf(l.el).style.display).toBe('none')
    l.setOpen(false)
    expect(badgeOf(l.el).style.display).toBe('flex')
  })

  it('coerces a negative/fractional count defensively', () => {
    const l = make()
    l.setUnread(-3)
    expect(badgeOf(l.el).style.display).toBe('none')
    l.setUnread(2.9)
    expect(badgeOf(l.el).textContent).toBe('2')
  })

  it('counts replies only, and shows updates alone as a dot', () => {
    const l = make()
    // 3 unread in total, 1 of them an update: the number says 2.
    l.setUnread(3, 1)
    expect(badgeOf(l.el).textContent).toBe('2')
    expect(badgeOf(l.el).style.display).toBe('flex')
    // Updates only: a dot with no number.
    l.setUnread(2, 2)
    const badge = badgeOf(l.el)
    expect(badge.style.display).toBe('flex')
    expect(badge.textContent).toBe('')
    expect(badge.style.minWidth).toBe('10px')
    // Back to a reply: the number returns at its full size.
    l.setUnread(1, 0)
    expect(badge.textContent).toBe('1')
    expect(badge.style.minWidth).toBe('20px')
  })

  it('shows nothing when there is nothing unread of either kind', () => {
    const l = make()
    l.setUnread(0, 0)
    expect(badgeOf(l.el).style.display).toBe('none')
  })

  it('never counts more updates than the total', () => {
    const l = make()
    l.setUnread(1, 5)
    expect(badgeOf(l.el).textContent).toBe('')
    expect(badgeOf(l.el).style.display).toBe('flex')
  })

  it('hides the dot while the widget is open', () => {
    const l = make()
    l.setUnread(1, 1)
    l.setOpen(true)
    expect(badgeOf(l.el).style.display).toBe('none')
    l.setOpen(false)
    expect(badgeOf(l.el).style.display).toBe('flex')
  })
})

const bubbleOf = () => document.querySelector('body > div') as HTMLElement

describe('launcher greeting bubble', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    try {
      sessionStorage.clear()
      localStorage.clear()
    } catch {
      /* ignore */
    }
  })

  it('is hidden until a greeting is set', () => {
    make()
    expect(bubbleOf().style.display).toBe('none')
  })

  it('shows the greeting text while closed', () => {
    const l = make()
    l.setGreeting('Need a hand?')
    const bubble = bubbleOf()
    expect(bubble.style.display).toBe('flex')
    expect(bubble.textContent).toContain('Need a hand?')
  })

  it('hides for an empty or whitespace greeting', () => {
    const l = make()
    l.setGreeting('   ')
    expect(bubbleOf().style.display).toBe('none')
    l.setGreeting('Hi')
    expect(bubbleOf().style.display).toBe('flex')
    l.setGreeting(null)
    expect(bubbleOf().style.display).toBe('none')
  })

  it('hides while the widget is open, returns on close', () => {
    const l = make()
    l.setGreeting('Hi there')
    l.setOpen(true)
    expect(bubbleOf().style.display).toBe('none')
    l.setOpen(false)
    expect(bubbleOf().style.display).toBe('flex')
  })

  it('clicking the text opens the widget', () => {
    let opened = 0
    const l = createLauncher({ placement: 'right', onClick: () => (opened += 1) })
    l.setGreeting('Hi')
    ;(bubbleOf().firstElementChild as HTMLElement).click() // the text span
    expect(opened).toBe(1)
  })

  it('dismiss hides it and persists across launchers', () => {
    const l = make()
    l.setGreeting('Hi')
    const bubble = bubbleOf()
    ;(bubble.lastElementChild as HTMLElement).click() // the × button
    expect(bubble.style.display).toBe('none')
    // A fresh launcher, as on the next page, stays dismissed.
    document.body.innerHTML = ''
    const l2 = make()
    l2.setGreeting('Hi again')
    expect(bubbleOf().style.display).toBe('none')
  })
})

describe('launcher label', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('is an icon-only circle with no label text by default', () => {
    const l = make()
    expect(l.el.textContent).toBe('')
    expect(l.el.style.width).toBe('48px')
    expect(l.el.style.borderRadius).toBe('50%')
  })

  it('setLabel renders the text beside the icon as a pill', () => {
    const l = make()
    l.setLabel('Chat with us')
    expect(l.el.textContent).toContain('Chat with us')
    expect(l.el.style.width).toBe('auto')
    expect(l.el.style.borderRadius).toBe('24px')
  })

  it('the visible label becomes the accessible name', () => {
    const l = make()
    l.setLabel('Chat with us')
    expect(l.el.getAttribute('aria-label')).toBe('Chat with us')
    l.setLabel(null)
    expect(l.el.getAttribute('aria-label')).toBe('Open help')
  })

  it('clearing the label returns to the icon-only circle', () => {
    const l = make()
    l.setLabel('Chat with us')
    l.setLabel('')
    expect(l.el.textContent).toBe('')
    expect(l.el.style.width).toBe('48px')
    expect(l.el.style.borderRadius).toBe('50%')
  })
})

describe('launcher setPlacement', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('moves the button between corners', () => {
    const l = make()
    expect(l.el.style.right).toBe('calc(24px + env(safe-area-inset-right, 0px))')
    l.setPlacement('left')
    expect(l.el.style.left).toBe('calc(24px + env(safe-area-inset-left, 0px))')
    expect(l.el.style.right).toBe('')
    l.setPlacement('right')
    expect(l.el.style.right).toBe('calc(24px + env(safe-area-inset-right, 0px))')
    expect(l.el.style.left).toBe('')
  })

  it('moves the greeting bubble to the same side', () => {
    const l = make()
    l.setGreeting('Hi')
    l.setPlacement('left')
    const bubble = bubbleOf()
    expect(bubble.style.left).toBe('calc(24px + env(safe-area-inset-left, 0px))')
    expect(bubble.style.right).toBe('')
  })
})

describe('launcher contained in a root', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    try {
      sessionStorage.clear()
      localStorage.clear()
    } catch {
      /* ignore */
    }
  })

  it('positions absolutely inside the root instead of the viewport', () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const l = createLauncher({ placement: 'right', root, onClick: () => {} })
    expect(l.el.parentElement).toBe(root)
    expect(l.el.style.position).toBe('absolute')
    expect(l.el.style.right).toBe('0px')
    expect(l.el.style.bottom).toBe('0px')
  })

  it('does not write the host-page greeting dismiss key', () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const l = createLauncher({ placement: 'right', root, onClick: () => {}, greetingDelayMs: 0 })
    l.setGreeting('Hi')
    const bubble = root.querySelector('div') as HTMLElement
    ;(bubble.lastElementChild as HTMLElement).click()
    expect(bubble.style.display).toBe('none')
    expect(sessionStorage.getItem('quackback:launcher-greeting-dismissed')).toBeNull()
    expect(localStorage.length).toBe(0)
  })
})

describe('launcher on an edge-to-edge phone page', () => {
  it('keeps the button and its bubble above the home indicator and clear of a side notch', () => {
    const l = createLauncher({ placement: 'right', onClick: () => {} })
    expect(l.el.style.bottom).toContain('safe-area-inset-bottom')
    expect(l.el.style.right).toContain('safe-area-inset-right')
    l.setPlacement('left')
    expect(l.el.style.left).toContain('safe-area-inset-left')
    l.remove()
  })
})

describe('launcher accessible name', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('names the button for what it opens and points at the panel it controls', () => {
    const l = make()
    expect(l.el.getAttribute('aria-label')).toBe('Open help')
    // The SDK points it at the panel once the panel exists.
    expect(l.el.hasAttribute('aria-controls')).toBe(false)
    expect(l.el.getAttribute('aria-expanded')).toBe('false')
    l.setOpen(true)
    expect(l.el.getAttribute('aria-label')).toBe('Close help')
    expect(l.el.getAttribute('aria-expanded')).toBe('true')
  })

  it('says the unread count the badge shows', () => {
    const l = make()
    l.setUnread(2)
    expect(l.el.getAttribute('aria-label')).toBe('Open help, 2 unread')
    l.setLabel('Chat with us')
    expect(l.el.getAttribute('aria-label')).toBe('Chat with us, 2 unread')
    l.setOpen(true)
    expect(l.el.getAttribute('aria-label')).toBe('Close help')
    l.setOpen(false)
    expect(l.el.getAttribute('aria-label')).toBe('Chat with us, 2 unread')
    l.setUnread(0)
    expect(l.el.getAttribute('aria-label')).toBe('Chat with us')
  })

  it('says the reply count, or that there are new updates', () => {
    const l = make()
    l.setUnread(3, 2)
    expect(l.el.getAttribute('aria-label')).toBe('Open help, 1 unread')
    l.setUnread(2, 2)
    expect(l.el.getAttribute('aria-label')).toBe('Open help, new updates')
    l.setOpen(true)
    expect(l.el.getAttribute('aria-label')).toBe('Close help')
    l.setOpen(false)
    expect(l.el.getAttribute('aria-label')).toBe('Open help, new updates')
    l.setUnread(0, 0)
    expect(l.el.getAttribute('aria-label')).toBe('Open help')
  })
})

describe('launcher hover', () => {
  it('returns to its resting shadow when the pointer leaves', () => {
    document.body.innerHTML = ''
    const l = make()
    const resting = l.el.style.boxShadow
    l.el.dispatchEvent(new Event('mouseenter'))
    expect(l.el.style.boxShadow).not.toBe(resting)
    l.el.dispatchEvent(new Event('mouseleave'))
    expect(l.el.style.boxShadow).toBe(resting)
  })
})

describe('launcher visibility', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    try {
      sessionStorage.clear()
      localStorage.clear()
    } catch {
      /* ignore */
    }
  })

  it('hides the greeting bubble with the button, and keeps it hidden', () => {
    const l = make()
    l.setGreeting('Need a hand?')
    l.setVisible(false)
    expect(l.el.style.display).toBe('none')
    expect(bubbleOf().style.display).toBe('none')
    // A greeting that lands later, or an open and close, does not bring it back.
    l.setGreeting('Still here')
    l.setOpen(true)
    l.setOpen(false)
    expect(bubbleOf().style.display).toBe('none')
    l.setVisible(true)
    expect(l.el.style.display).toBe('flex')
    expect(bubbleOf().style.display).toBe('flex')
  })
})

describe('launcher accessible name in the visitor language', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('says open, close and the unread count in the init locale', () => {
    const l = make('de')
    expect(l.el.getAttribute('aria-label')).toBe('Hilfe öffnen')
    l.setUnread(2)
    expect(l.el.getAttribute('aria-label')).toBe('Hilfe öffnen, 2 ungelesen')
    l.setOpen(true)
    expect(l.el.getAttribute('aria-label')).toBe('Hilfe schließen')
    l.setOpen(false)
    l.setUnread(1, 1)
    expect(l.el.getAttribute('aria-label')).toBe('Hilfe öffnen, neue Updates')
  })

  it.each([
    ['pt-BR', 'Abrir ajuda'],
    ['zh-CN', '打开帮助'],
    ['zh-TW', '開啟說明'],
    ['nl', 'Help openen'],
    ['th', 'เปิดความช่วยเหลือ'],
    ['xx', 'Open help'],
    [undefined, 'Open help'],
  ])('names the button for %s', (locale, name) => {
    expect(make(locale).el.getAttribute('aria-label')).toBe(name)
  })
})

describe('launcher with reduced motion', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const icons = (l: ReturnType<typeof make>) =>
    Array.from((l.el.firstElementChild as HTMLElement).children) as HTMLElement[]

  it('drops its transitions and the hover lift', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    )
    const l = make()
    expect(l.el.style.transition).toBe('none')
    expect(icons(l)).toHaveLength(2)
    for (const icon of icons(l)) expect(icon.style.transition).toBe('none')
    l.el.dispatchEvent(new Event('mouseenter'))
    expect(l.el.style.transform).not.toContain('translateY(-2px)')
  })

  it('follows the setting when it changes', () => {
    const query = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => query)
    )
    const l = make()
    expect(l.el.style.transition).toContain('transform')
    query.matches = true
    query.dispatchEvent(new Event('change'))
    expect(l.el.style.transition).toBe('none')
    for (const icon of icons(l)) expect(icon.style.transition).toBe('none')
    query.matches = false
    query.dispatchEvent(new Event('change'))
    expect(l.el.style.transition).toContain('transform')
    l.remove()
  })

  it('keeps them otherwise', () => {
    const l = make()
    expect(l.el.style.transition).toContain('transform')
    for (const icon of icons(l)) expect(icon.style.transition).toContain('transform')
  })
})

describe('launcher greeting timing', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits five seconds by default before the greeting shows', () => {
    const l = createLauncher({ placement: 'right', onClick: () => {} })
    l.reveal()
    l.setGreeting('Need a hand?')
    expect(bubbleOf().style.display).toBe('none')
    vi.advanceTimersByTime(4999)
    expect(bubbleOf().style.display).toBe('none')
    vi.advanceTimersByTime(1)
    expect(bubbleOf().style.display).toBe('flex')
  })

  it('follows greetingDelayMs, and does not restart for the same text', () => {
    const l = make(undefined, { greetingDelayMs: 2000 })
    l.setGreeting('Hi')
    vi.advanceTimersByTime(1500)
    // The fetched config sets the same greeting again.
    l.setGreeting('Hi')
    vi.advanceTimersByTime(500)
    expect(bubbleOf().style.display).toBe('flex')
  })

  it('shows at once with a delay of 0', () => {
    const l = make(undefined, { greetingDelayMs: 0 })
    l.setGreeting('Hi')
    expect(bubbleOf().style.display).toBe('flex')
  })

  it('cancels the wait when the launcher is removed', () => {
    const l = make(undefined, { greetingDelayMs: 1000 })
    l.setGreeting('Hi')
    expect(vi.getTimerCount()).toBe(1)
    l.remove()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('launcher greeting dismissal memory', () => {
  const DAY = 24 * 60 * 60 * 1000
  const dismiss = () => (bubbleOf().lastElementChild as HTMLElement).click()

  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const again = () => {
    document.body.innerHTML = ''
    const l = make()
    l.setGreeting('Hi again')
    return bubbleOf().style.display
  }

  it('stays dismissed for seven days, then may show again', () => {
    make().setGreeting('Hi')
    dismiss()
    vi.setSystemTime(Date.now() + 7 * DAY - 1000)
    expect(again()).toBe('none')
    vi.setSystemTime(Date.now() + 2000)
    expect(again()).toBe('flex')
  })

  it('keeps a dismissal from the older per-session memory', () => {
    sessionStorage.setItem('quackback:launcher-greeting-dismissed', '1')
    expect(again()).toBe('none')
  })

  it('reads a damaged stored value as not dismissed', () => {
    localStorage.setItem('quackback:launcher-greeting-dismissed-at', 'soon')
    expect(again()).toBe('flex')
  })

  it('dismisses for the page load when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const l = make()
    l.setGreeting('Hi')
    expect(bubbleOf().style.display).toBe('flex')
    dismiss()
    expect(bubbleOf().style.display).toBe('none')
    l.setOpen(true)
    l.setOpen(false)
    expect(bubbleOf().style.display).toBe('none')
  })
})

describe('launcher greeting on a phone', () => {
  let phone: EventTarget & { matches: boolean }
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    phone = Object.assign(new EventTarget(), { matches: true })
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) =>
        query.includes('max-width') ? phone : Object.assign(new EventTarget(), { matches: false })
      )
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not show on a narrow screen, and shows once it widens', () => {
    const l = make()
    l.setGreeting('Need a hand?')
    expect(bubbleOf().style.display).toBe('none')
    phone.matches = false
    phone.dispatchEvent(new Event('change'))
    expect(bubbleOf().style.display).toBe('flex')
    phone.matches = true
    phone.dispatchEvent(new Event('change'))
    expect(bubbleOf().style.display).toBe('none')
    l.remove()
  })

  it('still shows the badge on a narrow screen', () => {
    const l = make()
    l.setUnread(1, 1)
    expect(badgeOf(l.el).style.display).toBe('flex')
  })

  it('applies to the page, not to a preview contained in a root', () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const l = createLauncher({ placement: 'right', root, onClick: () => {}, greetingDelayMs: 0 })
    l.reveal()
    l.setGreeting('Hi')
    expect((root.querySelector('div') as HTMLElement).style.display).toBe('flex')
  })
})

describe('launcher live region for the badge', () => {
  let frames: Map<number, FrameRequestCallback>
  let nextFrame: number
  const live = () => document.querySelector('[role="status"]') as HTMLElement
  const flush = () => {
    const due = [...frames.values()]
    frames.clear()
    due.forEach((cb) => cb(0))
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    frames = new Map()
    nextFrame = 1
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(nextFrame, cb)
      return nextFrame++
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('says once that there are new updates, without moving focus', () => {
    const other = document.createElement('input')
    document.body.appendChild(other)
    other.focus()
    const l = make()
    l.setUnread(1, 1)
    flush()
    expect(live().textContent).toBe('Open help, new updates')
    expect(document.activeElement).toBe(other)
    // Still in the dot state: not said again.
    live().textContent = ''
    l.setUnread(2, 2)
    flush()
    expect(live().textContent).toBe('')
  })

  it('keeps the announcement through other launcher updates in the same frame', () => {
    const l = make()
    l.setUnread(1, 1)
    l.setWhatsNew(null)
    l.setGreeting('Hi')
    flush()
    expect(live().textContent).toBe('Open help, new updates')
    // Opening clears it.
    l.setOpen(true)
    expect(live().textContent).toBe('')
  })

  it('clears it when the dot gives way to a reply count', () => {
    const l = make()
    l.setUnread(1, 1)
    flush()
    l.setUnread(2, 1)
    expect(live().textContent).toBe('')
  })

  it('says nothing for the dot while the widget is open', () => {
    const l = make()
    l.setOpen(true)
    l.setUnread(1, 1)
    flush()
    expect(live().textContent).toBe('')
  })

  it('says nothing for the dot while the launcher is hidden, then says it once when shown', () => {
    const l = make()
    l.setVisible(false)
    l.setUnread(1, 1)
    flush()
    expect(live().textContent).toBe('')
    l.setVisible(true)
    flush()
    expect(live().textContent).toBe('Open help, new updates')
    // Hidden and shown again: not said a second time.
    live().textContent = ''
    l.setVisible(false)
    l.setVisible(true)
    l.setUnread(2, 2)
    flush()
    expect(live().textContent).toBe('')
  })

  it('waits for the launcher to be revealed before saying the dot', () => {
    const l = createLauncher({ placement: 'right', onClick: () => {}, greetingDelayMs: 0 })
    l.setUnread(1, 1)
    flush()
    expect(live().textContent).toBe('')
    l.reveal()
    flush()
    expect(live().textContent).toBe('Open help, new updates')
  })

  it('clears the dot announcement when the launcher is hidden', () => {
    const l = make()
    l.setUnread(1, 1)
    flush()
    l.setVisible(false)
    expect(live().textContent).toBe('')
  })

  it('does not say a dot that arrived while hidden once the widget has been opened', () => {
    const l = make()
    l.setVisible(false)
    l.setUnread(1, 1)
    l.setOpen(true)
    l.setVisible(true)
    l.setOpen(false)
    flush()
    expect(live().textContent).toBe('')
  })

  it('does not say a hidden dot that went away before the launcher showed', () => {
    const l = make()
    l.setVisible(false)
    l.setUnread(1, 1)
    l.setUnread(0, 0)
    l.setVisible(true)
    flush()
    expect(live().textContent).toBe('')
  })

  it('leaves the What’s new card to speak when it shows', () => {
    const l = make()
    l.setWhatsNew({
      count: 1,
      entry: {
        id: 'changelog_1',
        title: 'Faster search',
        excerpt: 'Search is faster.',
        publishedAt: '2026-11-20T10:00:00.000Z',
        date: 'Nov 20, 2026',
      },
      strings: { pill: '1 new update', action: 'See', dismiss: 'Dismiss', label: 'New' },
    })
    flush()
    l.setUnread(1, 1)
    flush()
    expect(live().textContent).toBe('1 new update: Faster search')
  })
})
