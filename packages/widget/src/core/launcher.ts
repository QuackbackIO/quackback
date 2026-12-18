import { launcherLabels } from './labels'
import { FULL_SCREEN_MEDIA } from './style'
import { cardPalette, type CardScheme } from './card-palette'
import { createWhatsNewCard, type WhatsNew, type WhatsNewCardHandle } from './whats-new-card'
import type {
  ReplyPreview,
  ReplyPreviewCardHandle,
  ReplyPreviewCardOptions,
} from './reply-preview-card'

export interface LauncherOptions {
  placement: 'left' | 'right'
  onClick: () => void
  /**
   * Mount the button (and greeting) inside this element with absolute
   * positioning. Used by the admin live preview so the real launcher sits in
   * the fake page instead of `position: fixed` on the viewport.
   */
  root?: HTMLElement
  /** The visitor's language, for the button's accessible name. */
  locale?: string
  /** The "What's new" card was clicked: open the widget on this entry. */
  onWhatsNewOpen?: (entryId: string) => void
  /** The "What's new" card was dismissed for this entry. */
  onWhatsNewDismiss?: (entryId: string) => void
  /** The "What's new" card appeared for an entry it had not shown yet. */
  onWhatsNewShown?: (data: WhatsNew) => void
  /** Builds the reply preview card. A launcher without it shows no reply
   *  preview and leaves the card's code out of its bundle. */
  replyCard?: (opts: ReplyPreviewCardOptions) => ReplyPreviewCardHandle
  /** The reply preview was clicked: open the widget on this conversation. */
  onReplyOpen?: (conversationId: string) => void
  /** The reply preview was dismissed. */
  onReplyDismiss?: (data: ReplyPreview) => void
  /** How long a greeting waits before it shows, in ms. Defaults to 5000;
   *  the admin preview passes 0. */
  greetingDelayMs?: number
}

export interface LauncherHandle {
  el: HTMLButtonElement
  setOpen(open: boolean): void
  /** Show or hide the button together with its greeting bubble. */
  setVisible(visible: boolean): void
  /** Replace the button colors (typically called after server config fetch). */
  setColors(colors: { backgroundColor?: string; foregroundColor?: string }): void
  /** Light or dark cards above the button (greeting, What's new, reply
   *  preview), decided as the button's colours are. Light by default. */
  setScheme(scheme: CardScheme): void
  /** Unread badge on the button, driven by the iframe's `quackback:unread`
   *  messages. `count` is the frame's total and `updates` the part of it that
   *  is unread updates: the badge shows the rest (replies) as a number, or a
   *  dot when only updates are unread, and nothing at 0. */
  setUnread(count: number, updates?: number): void
  /** Proactive greeting bubble beside the button (empty/unset hides it). Shown
   *  after a short delay, only while closed, not on a phone, and not within a
   *  week of a dismissal; clicking it opens the widget. Driven by the server
   *  config. */
  setGreeting(text: string | null | undefined): void
  /** "What's new" card above the button (null hides it). Shown only while
   *  closed, and in place of the greeting bubble. */
  setWhatsNew(data: WhatsNew | null): void
  /** Reply preview above the button (null hides it). Shown only while
   *  closed, ahead of the "What's new" card and the greeting bubble. */
  setReplyPreview(data: ReplyPreview | null): void
  /** Text label beside the icon — turns the circular button into a pill.
   *  Empty/unset restores the icon-only circle. Driven by the server config. */
  setLabel(text: string | null | undefined): void
  /** Move the button (and its greeting bubble) between bottom corners. */
  setPlacement(side: 'left' | 'right'): void
  /** Fade the button in. Called after initial colors are set to avoid a color flash. */
  reveal(): void
  remove(): void
}

// Quackback brand defaults — shown briefly before the server theme fetch
// completes, or as the permanent colors if the fetch fails.
const DEFAULT_BG = '#000000'
const DEFAULT_FG = '#facc15'

const MESSENGER_ICON =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><path d="M4.913 2.658c2.075-.27 4.19-.408 6.337-.408 2.147 0 4.262.139 6.337.408 1.922.25 3.291 1.861 3.405 3.727a4.403 4.403 0 0 0-1.032-.211 50.89 50.89 0 0 0-8.42 0c-2.358.196-4.04 2.19-4.04 4.434v4.286a4.47 4.47 0 0 0 2.433 3.984L7.28 21.53A.75.75 0 0 1 6 21v-4.03a48.527 48.527 0 0 1-1.087-.128C2.905 16.58 1.5 14.833 1.5 12.862V6.638c0-1.97 1.405-3.718 3.413-3.979Z"/><path d="M15.75 7.5c-1.376 0-2.739.057-4.086.169C10.124 7.797 9 9.103 9 10.609v4.285c0 1.507 1.128 2.814 2.67 2.94 1.243.102 2.5.157 3.768.165l2.782 2.781a.75.75 0 0 0 1.28-.53v-2.39l.33-.026c1.542-.125 2.67-1.433 2.67-2.94v-4.286c0-1.505-1.125-2.811-2.664-2.94A49.392 49.392 0 0 0 15.75 7.5Z"/></svg>'
const CLOSE_ICON =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M6 18L18 6M6 6l12 12" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const BUTTON_TRANSITION =
  'opacity 450ms ease, transform 200ms ease, box-shadow 200ms ease, background-color 200ms ease, color 200ms ease'
const ICON_TRANSITION =
  'opacity 220ms cubic-bezier(0.34,1.56,0.64,1), transform 220ms cubic-bezier(0.34,1.56,0.64,1)'

const LAUNCHER_SHADOW = '0 1px 6px rgba(15,23,42,0.08), 0 2px 24px rgba(15,23,42,0.16)'
const LAUNCHER_SHADOW_HOVER = '0 2px 8px rgba(15,23,42,0.10), 0 6px 28px rgba(15,23,42,0.20)'

const GREETING_DELAY_MS = 5000
const GREETING_DISMISSED_AT_KEY = 'quackback:launcher-greeting-dismissed-at'
/** The per-session dismissal key, honoured for the rest of its session. */
const GREETING_SESSION_KEY = 'quackback:launcher-greeting-dismissed'
const GREETING_DISMISS_MS = 7 * 24 * 60 * 60 * 1000

/** Whether the greeting was dismissed on this page within the last week. */
function greetingDismissedRecently(): boolean {
  try {
    if (sessionStorage.getItem(GREETING_SESSION_KEY) === '1') return true
    const at = Number(localStorage.getItem(GREETING_DISMISSED_AT_KEY))
    return at > 0 && Date.now() - at < GREETING_DISMISS_MS
  } catch {
    return false
  }
}

export function createLauncher(opts: LauncherOptions): LauncherHandle {
  let bg = DEFAULT_BG
  let fg = DEFAULT_FG
  // The badge shows unread only while the widget is CLOSED — an alert on the
  // close (X) icon would be nonsensical, and an open widget is already read.
  // Replies (and ticket updates) show as a number; unread updates alone as a dot.
  let replyCount = 0
  let hasUpdates = false
  let isOpen = false
  // hideLauncher hides the button and its greeting bubble together.
  let visible = true
  // Visible button label — when set, it doubles as the accessible name.
  let labelText = ''
  // The closed button's accessible name, saying what the badge shows.
  const labels = launcherLabels(opts.locale)
  const openLabel = () => {
    const base = labelText || labels.open
    if (replyCount > 0) return labels.unread(base, replyCount)
    return hasUpdates ? labels.updates(base) : base
  }
  // Follows the visitor's reduced-motion setting, also when it changes.
  const motionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
  let reduceMotion = !!motionQuery?.matches
  // Proactive greeting bubble state. A dismissal is remembered for a week so
  // the bubble invites without nagging on every page; when storage is blocked
  // it lasts the page load. A contained preview must not write that key — it
  // would hide the bubble for a later host visit.
  let greetingText: string | null = null
  let localDismissed = false
  // The greeting waits greetingDelayMs after it is first set.
  const greetingDelay = opts.greetingDelayMs ?? GREETING_DELAY_MS
  let greetingDue = greetingDelay <= 0
  let greetingTimer: ReturnType<typeof setTimeout> | undefined
  // The "What's new" card's content, and the card once created.
  let whatsNew: WhatsNew | null = null
  let whatsNewCard: WhatsNewCardHandle | null = null
  // The reply preview's content, and the card once created.
  let replyPreview: ReplyPreview | null = null
  let replyCard: ReplyPreviewCardHandle | null = null
  const contained = Boolean(opts.root)
  const edge = contained ? '0px' : '24px'
  // On a page that draws under the notch and system bars (viewport-fit=cover),
  // keep the button and its bubble clear of them; env() is 0px elsewhere.
  const sideEdge = (s: 'left' | 'right') =>
    contained ? edge : `calc(${edge} + env(safe-area-inset-${s}, 0px))`
  const bottomEdge = (px: number, containedPx: number) =>
    contained ? `${containedPx}px` : `calc(${px}px + env(safe-area-inset-bottom, 0px))`
  const greetingDismissed = () => localDismissed || (!contained && greetingDismissedRecently())
  // No greeting on a phone, where the full-screen panel's breakpoint applies.
  const phoneQuery =
    !contained && typeof window.matchMedia === 'function'
      ? window.matchMedia(FULL_SCREEN_MEDIA)
      : null

  const btn = document.createElement('button')
  Object.assign(btn.style, {
    position: contained ? 'absolute' : 'fixed',
    bottom: bottomEdge(24, 0),
    [opts.placement === 'left' ? 'left' : 'right']: sideEdge(
      opts.placement === 'left' ? 'left' : 'right'
    ),
    zIndex: '2147483647',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '48px',
    height: '48px',
    padding: '0',
    border: 'none',
    borderRadius: '50%',
    backgroundColor: bg,
    color: fg,
    fontSize: '14px',
    fontWeight: '600',
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    cursor: 'pointer',
    boxShadow: LAUNCHER_SHADOW,
    opacity: '0',
  })
  btn.setAttribute('aria-label', openLabel())
  btn.setAttribute('aria-expanded', 'false')

  const wrapper = document.createElement('div')
  Object.assign(wrapper.style, {
    position: 'relative',
    display: 'flex',
    width: '28px',
    height: '28px',
    flexShrink: '0',
  })

  const iconMessenger = document.createElement('span')
  Object.assign(iconMessenger.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    display: 'flex',
    opacity: '1',
    transform: 'rotate(0deg)',
  })
  iconMessenger.innerHTML = MESSENGER_ICON
  const iconClose = document.createElement('span')
  Object.assign(iconClose.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    display: 'flex',
    opacity: '0',
    transform: 'rotate(-90deg)',
  })
  iconClose.innerHTML = CLOSE_ICON
  const applyMotion = () => {
    btn.style.transition = reduceMotion ? 'none' : BUTTON_TRANSITION
    iconMessenger.style.transition = reduceMotion ? 'none' : ICON_TRANSITION
    iconClose.style.transition = reduceMotion ? 'none' : ICON_TRANSITION
    if (reduceMotion) btn.style.transform = 'translateY(0)'
    whatsNewCard?.applyMotion()
    replyCard?.applyMotion()
  }
  const onMotionChange = () => {
    reduceMotion = !!motionQuery?.matches
    applyMotion()
  }
  applyMotion()
  motionQuery?.addEventListener?.('change', onMotionChange)
  wrapper.appendChild(iconMessenger)
  wrapper.appendChild(iconClose)
  btn.appendChild(wrapper)

  // Optional text label next to the icon. Hidden until setLabel arrives with
  // the server config; the badge stays the last child either way.
  const labelSpan = document.createElement('span')
  Object.assign(labelSpan.style, {
    display: 'none',
    maxWidth: '180px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  })
  btn.appendChild(labelSpan)

  // Unread-count badge, top-right of the button. Its own colors (not the theme
  // fg/bg) so it always reads as an alert against any launcher color.
  const badge = document.createElement('span')
  Object.assign(badge.style, {
    position: 'absolute',
    top: '-2px',
    right: '-2px',
    display: 'none',
    minWidth: '20px',
    height: '20px',
    padding: '0 5px',
    boxSizing: 'border-box',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '10px',
    backgroundColor: '#dc2626',
    color: '#ffffff',
    fontSize: '11px',
    fontWeight: '700',
    lineHeight: '1',
    boxShadow: '0 0 0 2px rgba(255,255,255,0.9)',
    pointerEvents: 'none',
  })
  btn.appendChild(badge)

  // A number for replies; a small dot, with no number, for updates alone.
  const renderBadge = () => {
    const dot = replyCount === 0
    badge.textContent = dot ? '' : replyCount > 9 ? '9+' : String(replyCount)
    Object.assign(badge.style, {
      display: (replyCount > 0 || hasUpdates) && !isOpen ? 'flex' : 'none',
      top: dot ? '0px' : '-2px',
      right: dot ? '0px' : '-2px',
      minWidth: dot ? '10px' : '20px',
      height: dot ? '10px' : '20px',
      padding: dot ? '0' : '0 5px',
    })
  }

  // Proactive greeting bubble — a fixed card sitting just above the button on
  // the same side. Clicking the text opens the widget; the × dismisses it for
  // a week. Card colours of its own (light or dark) so it reads over any
  // launcher colour.
  const side = opts.placement === 'left' ? 'left' : 'right'
  const bubble = document.createElement('div')
  bubble.setAttribute('data-quackback-greeting', '')
  Object.assign(bubble.style, {
    position: contained ? 'absolute' : 'fixed',
    bottom: bottomEdge(84, 84),
    [side]: sideEdge(side),
    zIndex: '2147483646',
    display: 'none',
    alignItems: 'center',
    gap: '8px',
    maxWidth: '260px',
    padding: '10px 12px',
    borderRadius: '14px',
    backgroundColor: '#ffffff',
    color: '#111827',
    fontSize: '13px',
    lineHeight: '1.35',
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    boxShadow: '0 12px 32px rgba(0,0,0,0.22), 0 4px 12px rgba(0,0,0,0.12)',
  })
  const bubbleText = document.createElement('span')
  Object.assign(bubbleText.style, { cursor: 'pointer', flex: '1' })
  bubbleText.addEventListener('click', () => opts.onClick())
  const bubbleClose = document.createElement('button')
  bubbleClose.type = 'button'
  bubbleClose.setAttribute('aria-label', 'Dismiss')
  bubbleClose.textContent = '×'
  Object.assign(bubbleClose.style, {
    flexShrink: '0',
    width: '18px',
    height: '18px',
    padding: '0',
    border: 'none',
    borderRadius: '50%',
    background: 'transparent',
    color: '#9ca3af',
    fontSize: '16px',
    lineHeight: '1',
    cursor: 'pointer',
  })
  // Cards wait for the button: none shows above a launcher not yet revealed.
  let revealed = false
  // A visitor who dismissed the reply preview or the What's new card is not
  // offered the greeting in its place for the rest of the page load.
  let whatsNewDismissed = false
  // One card at a time above the button, by priority.
  const pickCard = (): 'reply' | 'whats-new' | 'greeting' | null => {
    if (!revealed || !visible || isOpen) return null
    if (replyPreview && opts.replyCard) return 'reply'
    if (whatsNew) return 'whats-new'
    if (
      greetingText &&
      greetingDue &&
      !phoneQuery?.matches &&
      !greetingDismissed() &&
      !whatsNewDismissed
    )
      return 'greeting'
    return null
  }
  // Which card (or the updates dot) the live region last spoke for.
  let spokenFor: 'reply' | 'whats-new' | 'updates' | null = null
  // The dot speaks for itself while the button is showing, closed, shows the
  // dot, and no speaking card is above it.
  const dotMaySpeak = (card: ReturnType<typeof pickCard>) =>
    revealed &&
    visible &&
    !isOpen &&
    replyCount === 0 &&
    hasUpdates &&
    (card === null || card === 'greeting')
  // A dot that arrives while the button is not showing is said once it shows.
  let dotUnsaid = false
  const renderGreeting = () => {
    const card = pickCard()
    bubble.style.display = card === 'greeting' ? 'flex' : 'none'
    replyCard?.render(card === 'reply' ? replyPreview : null)
    whatsNewCard?.render(card === 'whats-new' ? whatsNew : null)
    // A hidden card leaves nothing behind for a screen reader to find.
    if (card !== spokenFor && !(spokenFor === 'updates' && dotMaySpeak(card))) clearAnnouncement()
    if (dotUnsaid && revealed && visible) {
      dotUnsaid = false
      if (dotMaySpeak(card)) announce(openLabel(), 'updates')
    }
  }
  phoneQuery?.addEventListener?.('change', renderGreeting)
  bubbleClose.addEventListener('click', () => {
    localDismissed = true
    if (!contained) {
      try {
        localStorage.setItem(GREETING_DISMISSED_AT_KEY, String(Date.now()))
      } catch {
        /* storage blocked: dismissed for this page load only */
      }
    }
    renderGreeting()
  })
  bubble.appendChild(bubbleText)
  bubble.appendChild(bubbleClose)
  const mount = opts.root ?? document.body
  mount.appendChild(bubble)

  let scheme: CardScheme = 'light'
  const paintGreeting = () => {
    const p = cardPalette(scheme)
    bubble.style.backgroundColor = p.surface
    bubble.style.color = p.ink
    bubble.style.boxShadow = p.shadow
    // Lighter than the card's muted words, as it always was on white.
    bubbleClose.style.color = scheme === 'dark' ? p.muted : '#9ca3af'
  }

  // Screen readers hear a card once, politely, when it appears. The region
  // lives from creation, outside any card that toggles display, and gets its
  // text a frame after the card shows, so the change is announced.
  const live = document.createElement('span')
  live.setAttribute('role', 'status')
  live.setAttribute('aria-live', 'polite')
  Object.assign(live.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: '0',
    border: '0',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
  })
  mount.appendChild(live)
  // Emptied first, so the same words said again are announced again.
  let announceFrame = 0
  const announce = (text: string, card: 'reply' | 'whats-new' | 'updates') => {
    spokenFor = card
    live.textContent = ''
    cancelAnimationFrame(announceFrame)
    announceFrame = requestAnimationFrame(() => {
      announceFrame = 0
      live.textContent = text
    })
  }
  const clearAnnouncement = () => {
    spokenFor = null
    if (announceFrame) cancelAnimationFrame(announceFrame)
    announceFrame = 0
    live.textContent = ''
  }

  // The "What's new" card, created when there is first something to show.
  let spokenId: string | null = null
  let cardSide: 'left' | 'right' = side
  let accent: { backgroundColor: string; foregroundColor: string } | null = null
  const ensureWhatsNewCard = (): WhatsNewCardHandle => {
    if (whatsNewCard) return whatsNewCard
    whatsNewCard = createWhatsNewCard({
      mount,
      side: cardSide,
      contained,
      reduceMotion: () => reduceMotion,
      sideEdge,
      bottom: bottomEdge(84, 84),
      onOpen: (entryId) => opts.onWhatsNewOpen?.(entryId),
      onDismiss: (entryId) => {
        const hadFocus = whatsNewCard?.el.contains(document.activeElement) ?? false
        whatsNew = null
        whatsNewDismissed = true
        renderGreeting()
        if (hadFocus) btn.focus()
        opts.onWhatsNewDismiss?.(entryId)
      },
      onShown: (data) => {
        // Said once per entry; reopening the launcher does not repeat it.
        if (spokenId !== data.entry.id) {
          spokenId = data.entry.id
          announce(`${data.strings.pill}: ${data.entry.title}`, 'whats-new')
        }
        opts.onWhatsNewShown?.(data)
      },
    })
    if (accent) whatsNewCard.setAccent(accent)
    whatsNewCard.setScheme(scheme)
    return whatsNewCard
  }

  // The reply preview, created when there is first a reply to show.
  let spokenReplyId: string | null = null
  const ensureReplyCard = (build: NonNullable<LauncherOptions['replyCard']>) => {
    if (replyCard) return
    replyCard = build({
      mount,
      side: cardSide,
      contained,
      reduceMotion: () => reduceMotion,
      sideEdge,
      bottom: bottomEdge(88, 88),
      onOpen: (conversationId) => opts.onReplyOpen?.(conversationId),
      onDismiss: (data) => {
        const hadFocus = replyCard?.el.contains(document.activeElement) ?? false
        replyPreview = null
        whatsNewDismissed = true
        renderGreeting()
        if (hadFocus) btn.focus()
        opts.onReplyDismiss?.(data)
      },
      onShown: (data) => {
        // Said once per new reply; reopening the launcher does not repeat it.
        const newest = data.messages[data.messages.length - 1].id
        if (spokenReplyId !== newest) {
          spokenReplyId = newest
          announce(data.strings.announce, 'reply')
        }
      },
    })
    if (accent) replyCard.setAccent(accent)
    replyCard.setScheme(scheme)
  }

  btn.addEventListener('mouseenter', () => {
    if (!reduceMotion) btn.style.transform = 'translateY(-2px)'
    btn.style.boxShadow = LAUNCHER_SHADOW_HOVER
  })
  btn.addEventListener('mouseleave', () => {
    if (!reduceMotion) btn.style.transform = 'translateY(0)'
    btn.style.boxShadow = LAUNCHER_SHADOW
  })
  btn.addEventListener('click', opts.onClick)

  mount.appendChild(btn)

  return {
    el: btn,
    setOpen(open) {
      isOpen = open
      // Opening shows the updates themselves: the dot has nothing left to say.
      if (open) dotUnsaid = false
      btn.setAttribute('aria-expanded', open ? 'true' : 'false')
      btn.setAttribute('aria-label', open ? labels.close : openLabel())
      iconMessenger.style.opacity = open ? '0' : '1'
      iconMessenger.style.transform = open ? 'rotate(90deg)' : 'rotate(0deg)'
      iconClose.style.opacity = open ? '1' : '0'
      iconClose.style.transform = open ? 'rotate(0deg)' : 'rotate(-90deg)'
      renderBadge()
      renderGreeting()
    },
    setVisible(show) {
      visible = show
      btn.style.display = show ? 'flex' : 'none'
      renderGreeting()
    },
    setColors(colors) {
      if (colors.backgroundColor) {
        bg = colors.backgroundColor
        btn.style.backgroundColor = bg
      }
      if (colors.foregroundColor) {
        fg = colors.foregroundColor
        btn.style.color = fg
      }
      // The card's count pill wears the launcher's colours.
      accent = { backgroundColor: bg, foregroundColor: fg }
      whatsNewCard?.setAccent(accent)
      replyCard?.setAccent(accent)
    },
    setScheme(next) {
      scheme = next
      paintGreeting()
      whatsNewCard?.setScheme(next)
      replyCard?.setScheme(next)
    },
    setUnread(count, updates = 0) {
      const total = Math.max(0, Math.floor(count))
      const updateCount = Math.min(total, Math.max(0, Math.floor(updates)))
      const wasDot = replyCount === 0 && hasUpdates
      replyCount = total - updateCount
      hasUpdates = updateCount > 0
      const isDot = replyCount === 0 && hasUpdates
      if (!isDot) dotUnsaid = false
      renderBadge()
      if (isOpen) return
      // A screen reader hears what the badge shows: the count in the name, and
      // a new dot once, unless a card above the button is speaking.
      btn.setAttribute('aria-label', openLabel())
      const card = pickCard()
      if (!dotMaySpeak(card)) {
        if (spokenFor === 'updates') clearAnnouncement()
        if (isDot && !wasDot && !(revealed && visible)) dotUnsaid = true
      } else if (!wasDot) {
        announce(openLabel(), 'updates')
      }
    },
    setGreeting(text) {
      const next = text?.trim() || null
      if (contained && next !== greetingText) localDismissed = false
      if (!next) {
        clearTimeout(greetingTimer)
        greetingTimer = undefined
      } else if (!greetingDue && !greetingTimer) {
        greetingTimer = setTimeout(() => {
          greetingDue = true
          renderGreeting()
        }, greetingDelay)
      }
      greetingText = next
      bubbleText.textContent = greetingText ?? ''
      renderGreeting()
    },
    setWhatsNew(data) {
      whatsNew = data
      if (data) ensureWhatsNewCard()
      renderGreeting()
    },
    setReplyPreview(data) {
      replyPreview = data
      if (data && opts.replyCard) ensureReplyCard(opts.replyCard)
      renderGreeting()
    },
    setLabel(text) {
      labelText = text?.trim() ?? ''
      const show = labelText.length > 0
      labelSpan.textContent = labelText
      labelSpan.style.display = show ? 'block' : 'none'
      // Pill vs. icon-only circle.
      btn.style.width = show ? 'auto' : '48px'
      btn.style.borderRadius = show ? '24px' : '50%'
      btn.style.padding = show ? '0 16px 0 10px' : '0'
      btn.style.gap = show ? '8px' : '0'
      if (!isOpen) btn.setAttribute('aria-label', openLabel())
    },
    setPlacement(side) {
      btn.style.left = side === 'left' ? sideEdge('left') : ''
      btn.style.right = side === 'right' ? sideEdge('right') : ''
      bubble.style.left = side === 'left' ? sideEdge('left') : ''
      bubble.style.right = side === 'right' ? sideEdge('right') : ''
      cardSide = side
      whatsNewCard?.setSide(side)
      replyCard?.setSide(side)
    },
    reveal() {
      btn.style.opacity = '1'
      revealed = true
      renderGreeting()
    },
    remove() {
      motionQuery?.removeEventListener?.('change', onMotionChange)
      phoneQuery?.removeEventListener?.('change', renderGreeting)
      clearTimeout(greetingTimer)
      btn.remove()
      bubble.remove()
      live.remove()
      whatsNewCard?.remove()
      replyCard?.remove()
    },
  }
}
