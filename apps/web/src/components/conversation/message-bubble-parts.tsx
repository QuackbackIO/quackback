/** Rendering primitives shared by the agent inbox and the customer thread. */
import type { TiptapContent } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'

/** Small grey "(edited)" beside the timestamp, the same mark Slack uses. */
export function EditedMark({ label, title }: { label: string; title?: string }) {
  return (
    <span className="text-muted-foreground/50" title={title}>
      {label}
    </span>
  )
}

/** 'self' = the thread's own side (visitor in the messenger; agent/assistant
 *  outbound in the admin thread) — brand-primary fill, right-aligned. 'peer'
 *  = the other party — neutral muted fill, left-aligned. */
export type BubbleSide = 'self' | 'peer'

/**
 * The chat-bubble surface: geometry (max-width, radius, padding) is identical
 * for every side, only the fill + text color vary. Both `AgentMessageBubble`
 * and `VisitorMessageBubble` call this so admin and messenger bubbles cannot
 * drift apart. An internal note keeps 'self' geometry (it renders on the
 * agent's side of the admin thread) but swaps the fill for the amber tint
 * that has marked notes since the flat-row era — readable in both themes at
 * this opacity, same as the flag/note tints this replaces.
 *
 * `opts.agentSelf` scopes the softer fill to the admin thread's own side
 * (human replies and Quackback AI's replies alike) so a full workday of reading it
 * isn't spent against the saturated brand-primary yellow — human replies get
 * a soft blue, `opts.assistant` (Quackback AI's own replies) get a soft purple so
 * the two are visually distinct at a glance. Deliberately opt-in:
 * `VisitorMessageBubble` never passes it, so the customer-facing
 * widget/portal keeps the brand-primary bubble for the visitor's own
 * messages.
 */
export function bubbleClasses(
  side: BubbleSide,
  opts: { note?: boolean; agentSelf?: boolean; assistant?: boolean } = {}
): string {
  if (opts.note) {
    return 'max-w-[85%] rounded-2xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2.5 text-foreground'
  }
  if (side === 'self' && opts.agentSelf) {
    return opts.assistant
      ? 'max-w-[85%] rounded-2xl bg-purple-500/15 px-3.5 py-2.5 text-foreground dark:bg-purple-500/20'
      : 'max-w-[85%] rounded-2xl bg-blue-500/15 px-3.5 py-2.5 text-foreground dark:bg-blue-500/20'
  }
  return cn(
    'max-w-[85%] rounded-2xl px-3.5 py-2.5',
    side === 'self' ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'
  )
}

/** Rich (TipTap) content's text color has to match the bubble's fill — on the
 *  brand-primary bubble it needs `text-primary-foreground` so prose text
 *  isn't near-invisible; everywhere else it's the standard body tone. */
export function bubbleContentTextClass(
  side: BubbleSide,
  opts: { note?: boolean; agentSelf?: boolean } = {}
): string {
  const color =
    side === 'self' && !opts.note && !opts.agentSelf
      ? 'text-primary-foreground'
      : 'text-foreground/90'
  return cn(
    color,
    '[&_p]:text-inherit [&_a]:text-inherit! [&_strong]:text-inherit [&_em]:text-inherit [&_code]:text-inherit [&_pre]:text-inherit [&_blockquote]:text-inherit [&_h1]:text-inherit [&_h2]:text-inherit [&_h3]:text-inherit [&_h4]:text-inherit [&_h5]:text-inherit [&_h6]:text-inherit [&_table]:text-inherit [&_thead]:text-inherit [&_th]:text-inherit [&_td]:text-inherit [&_li::marker]:text-inherit',
    '[&_code]:bg-foreground/5 [&_pre]:bg-foreground/5'
  )
}

/**
 * The rich body worth rendering: null when the doc is absent or carries nothing
 * visible (a composer sends an empty paragraph with an attachment-only message).
 */
export function visibleRichBody(
  contentJson: TiptapContent | null | undefined
): TiptapContent | null {
  return contentJson && !isEmptyTiptapDoc(contentJson) ? contentJson : null
}

/** An email that came with no HTML part is stored as its text alone. That text
 *  is what the sender typed, not Markdown, so it is shown character for
 *  character; an email with a rich body renders from its document instead. */
export function isPlainTextEmail(
  viaEmail: boolean | undefined,
  richBody: TiptapContent | null
): boolean {
  return !!viaEmail && richBody === null
}

/**
 * Whether a message has a body for its bubble. One that carries only
 * attachments has none: its attachments render on their own, with no empty
 * bubble above them.
 */
export function hasBubbleBody(content: string, richBody: TiptapContent | null): boolean {
  return richBody !== null || content.trim().length > 0
}
