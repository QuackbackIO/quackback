/**
 * The conversation message bubbles, one per audience:
 *
 *  - AgentMessageBubble: the admin thread — same chat-bubble idiom as the
 *    messenger (avatar beside a bubble, attribution below), plus the
 *    agent-only affordances (reactions, flag/mark-unread/delete hover
 *    toolbar, track-as-feedback) arriving as props; absent props hide them.
 *    Internal notes keep 'self' geometry with an amber fill instead of the
 *    brand one.
 *  - VisitorMessageBubble: the messenger bubble — muted on the left for the
 *    team and assistant with an attribution line below, brand-colored on the
 *    right for the visitor.
 *
 * `bubbleClasses`/`bubbleContentTextClass` below are the shared surface
 * tokens both bubbles render from (UNIFIED-INBOX-SPEC.md §2.6) — geometry
 * and fill live in one place so the two idioms cannot drift apart.
 */
import type { IntlShape } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { memo, useCallback, useRef, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import {
  EllipsisVerticalIcon,
  TrashIcon,
  PencilSquareIcon,
  EnvelopeIcon,
  FaceSmileIcon,
  BookmarkIcon as BookmarkSolidIcon,
  ChatBubbleLeftRightIcon,
  AdjustmentsHorizontalIcon,
  LightBulbIcon,
  ArrowTopRightOnSquareIcon,
  ClockIcon,
  CheckIcon,
  ExclamationCircleIcon,
} from '@heroicons/react/24/solid'
import { BookmarkIcon, PencilIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { Avatar } from '@/components/ui/avatar'
import { AttachmentList } from '@/components/shared/files/attachment-list'
import { ReactionChip } from '@/components/shared/reaction-chip'
import { NoteContent } from '@/components/admin/conversation/note-content'
import { ViaApiBadge } from '@/components/admin/conversation/via-api-badge'
import { isJumboEmojiMessage, JUMBO_EMOJI_CLASS } from '@/lib/shared/conversation/jumbo-emoji'
import { RichTextContent } from '@/components/ui/rich-text-content'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'
import { EmbedHydration } from '@/components/shared/embed-hydration'
import { MessageMarkdown } from '@/components/shared/conversation/message-markdown'
import { PlainTextMessage } from '@/components/shared/conversation/plain-text-message'
import type { EmbedOpenMode } from '@/components/shared/quackback-embed-card'
import { LinkPreviews } from '@/components/shared/link-preview-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { REACTION_EMOJIS, CSAT_FACES } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'
import type { TiptapContent, WorkflowBlockPayload } from '@/lib/shared/db-types'
import type { ConversationMessageId } from '@quackback/ids'
import type {
  AgentConversationMessageDTO,
  ChannelDelivery,
  ConversationAttachment,
  ConversationMessageCitation,
} from '@/lib/shared/conversation/types'
import { getChannelDescriptor } from '@/lib/shared/channels'
import type { MessageTranslationDisplay } from '@/lib/shared/conversation/translation'
import type { BlockState } from '@/components/shared/conversation/conversation-rows'
import {
  AssistantSourcesTrace,
  AssistantAnswer,
} from '@/components/shared/conversation/assistant-turn'
import { PendingActionCard } from '@/components/conversation/pending-action-card'
import { MessageFileMenuItems } from '@/components/conversation/message-file-actions'
import { RichTextEditor } from '@/components/ui/rich-text-editor'
import type { MentionItemRef } from '@/components/ui/mention-extension'
import {
  CONVERSATION_EDITOR_FEATURES,
  CONVERSATION_NOTE_FEATURES,
} from '@/components/conversation/conversation-editor-features'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { AdminSystemNotice } from './admin-system-notice'

/** A message's time of day, e.g. "3:04 PM". */
const TIME_LABEL: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }

/**
 * A message's time of day. The format switches after hydration, so it lives in
 * a leaf and a bubble does not re-render for it.
 */
function MessageTime({ iso }: { iso: string }) {
  const formatDate = useLocalDateFormatter()
  return <span>{formatDate(iso, TIME_LABEL)}</span>
}

/** The "(edited)" mark, titled with the time of the edit. */
function EditedAt({ iso }: { iso: string }) {
  const intl = useOptionalIntl()
  const formatDate = useLocalDateFormatter()
  return (
    <EditedMark
      label={intl.formatMessage({
        id: 'admin.inbox.messageBubble.edited',
        defaultMessage: '(edited)',
      })}
      title={intl.formatMessage(
        { id: 'admin.inbox.messageBubble.editedAt', defaultMessage: 'Edited {time}' },
        { time: formatDate(iso, TIME_LABEL) }
      )}
    />
  )
}

/** Small grey "(edited)" beside the timestamp, the same mark Slack uses. */
function EditedMark({ label, title }: { label: string; title?: string }) {
  return (
    <span className="text-muted-foreground/50" title={title}>
      {label}
    </span>
  )
}

function channelDeliveryLabel(delivery: ChannelDelivery, intl: IntlShape): string {
  const name =
    getChannelDescriptor(delivery.channel)?.label ??
    intl.formatMessage({ id: 'admin.inbox.messageBubble.channel', defaultMessage: 'channel' })
  if (delivery.status === 'pending') {
    return intl.formatMessage(
      { id: 'admin.inbox.messageBubble.sendingTo', defaultMessage: 'Sending to {name}' },
      { name }
    )
  }
  if (delivery.status === 'sent') {
    return intl.formatMessage(
      { id: 'admin.inbox.messageBubble.sentTo', defaultMessage: 'Sent to {name}' },
      { name }
    )
  }
  return (
    delivery.error ||
    intl.formatMessage(
      {
        id: 'admin.inbox.messageBubble.couldNotSendTo',
        defaultMessage: 'Could not send to {name}',
      },
      { name }
    )
  )
}

function ChannelDeliveryTicks({
  delivery,
  onRetry,
}: {
  delivery: ChannelDelivery
  onRetry?: () => void
}) {
  const intl = useOptionalIntl()
  const label = channelDeliveryLabel(delivery, intl)
  const failed = delivery.status === 'failed'
  const icon =
    delivery.status === 'pending' ? (
      <ClockIcon className="h-3 w-3 animate-pulse" />
    ) : delivery.status === 'sent' ? (
      <CheckIcon className="h-3 w-3" />
    ) : (
      <ExclamationCircleIcon className="h-3 w-3" />
    )
  if (failed && onRetry) {
    const retryLabel = label.endsWith('.') ? `${label} Retry` : `${label}. Retry`
    return (
      <button
        type="button"
        className="inline-flex shrink-0 items-center text-destructive"
        aria-label={retryLabel}
        title={retryLabel}
        onClick={onRetry}
      >
        {icon}
      </button>
    )
  }
  return (
    <span
      className={cn('inline-flex shrink-0 items-center', failed && 'text-destructive')}
      aria-label={label}
      title={label}
    >
      {icon}
    </span>
  )
}

/** `issue_type` -> "Issue type" — good enough for an attribute key with no
 *  display-name lookup available on the message payload (the block snapshot
 *  only ever carries the raw key). */
function humanizeAttributeKey(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Read-only rendering of a conversational block's affordance for the agent
 * inbox (PHASE-C-CONVERSATIONAL-UX-BRIEF.md — the admin thread shows the
 * prompt bubble plus a passive summary of what the customer sees: a chip row
 * for buttons, a "waiting for" caption for collect, an inert emoji row for
 * CSAT. Never interactive — an agent cannot answer on the customer's behalf
 * by tapping here. `message`/`replyTime` blocks have no affordance beyond
 * the prompt bubble itself, so this renders nothing for them.
 *
 * `state` is the same conversation-rows.ts derivation the customer-facing
 * widget renders from (undefined only for a caller that hasn't threaded a
 * block-states map through yet, treated like 'pending' below so the summary
 * degrades to its original always-live look rather than guessing wrong).
 * Answered/superseded no longer render as if the block were still awaiting a
 * reply — collect flips its caption to a quiet "Answered", and buttons dims
 * to signal the options are no longer live (the "Waiting for: …" caption that
 * never resolved once the customer replied was the bug this fixes).
 */
function AgentBlockSummary({ block, state }: { block: WorkflowBlockPayload; state?: BlockState }) {
  const intl = useOptionalIntl()
  const resolved = state === 'chosen' || state === 'superseded'
  switch (block.kind) {
    case 'buttons':
      return (
        <div
          className={cn('mt-1.5 flex flex-wrap gap-1', resolved && 'opacity-60 grayscale')}
          aria-hidden
        >
          {block.options.map((o) => (
            <Badge key={o.key} variant="outline" size="sm" className="bg-background/60">
              {o.label}
            </Badge>
          ))}
        </div>
      )
    case 'collect':
    case 'collectReply':
      if (state === 'superseded') return null
      return (
        <p className="mt-1 text-[11px] text-muted-foreground/80">
          {intl.formatMessage(
            state === 'chosen'
              ? { id: 'admin.inbox.messageBubble.answered', defaultMessage: 'Answered: {name}' }
              : {
                  id: 'admin.inbox.messageBubble.waitingFor',
                  defaultMessage: 'Waiting for: {name}',
                },
            { name: humanizeAttributeKey(block.attributeKey) }
          )}
        </p>
      )
    case 'csat':
      return (
        <div className="mt-1.5 flex gap-1 text-base leading-none opacity-70" aria-hidden>
          {CSAT_FACES.map((face) => (
            <span key={face}>{face}</span>
          ))}
        </div>
      )
    default:
      return null
  }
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
function visibleRichBody(contentJson: TiptapContent | null | undefined): TiptapContent | null {
  return contentJson && !isEmptyTiptapDoc(contentJson) ? contentJson : null
}

/** An email that came with no HTML part is stored as its text alone. That text
 *  is what the sender typed, not Markdown, so it is shown character for
 *  character; an email with a rich body renders from its document instead. */
function isPlainTextEmail(viaEmail: boolean | undefined, richBody: TiptapContent | null): boolean {
  return !!viaEmail && richBody === null
}

/**
 * Whether a message has a body for its bubble. One that carries only
 * attachments has none: its attachments render on their own, with no empty
 * bubble above them.
 */
function hasBubbleBody(content: string, richBody: TiptapContent | null): boolean {
  return richBody !== null || content.trim().length > 0
}

/** A thin "New" divider rendered immediately above the first unread message. */
export function UnreadDivider() {
  const intl = useOptionalIntl()
  return (
    <div
      className="my-1.5 flex items-center gap-2"
      role="separator"
      aria-label={intl.formatMessage({
        id: 'admin.inbox.messageBubble.newMessages',
        defaultMessage: 'New messages',
      })}
    >
      <span className="h-px flex-1 bg-primary/30" />
      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-primary">
        {intl.formatMessage({ id: 'admin.inbox.messageBubble.new', defaultMessage: 'New' })}
      </span>
      <span className="h-px flex-1 bg-primary/30" />
    </div>
  )
}

interface AgentMessageBubbleProps {
  message: AgentConversationMessageDTO
  /** All callbacks below take the message's own id (or the whole message,
   *  where the caller needs its content) rather than being pre-bound to this
   *  row — so the parent can pass one stable, top-level `useCallback`
   *  dispatcher to every row instead of a fresh closure per message per
   *  render. That's what lets `memo` below actually skip unrelated rows on a
   *  re-render (perf review). */
  onDelete?: (messageId: ConversationMessageId) => void
  /** Author-only. Opens an inline editor; the server repeats the authorship check. */
  canEdit?: boolean
  /** Your own message, or anyone's for a moderator; the server repeats the check. */
  canDelete?: boolean
  onEdit?: (
    messageId: ConversationMessageId,
    draft: { content: string; contentJson: TiptapContent | null }
  ) => Promise<void>
  /** The inbox item this thread shows. Editing an internal note marks the
   *  teammates who cannot see it in the @mention list, as the note composer
   *  does. */
  mentionItem?: MentionItemRef
  /** Toggle the caller's reaction with `emoji` (hasReacted = current state). */
  onToggleReaction?: (messageId: ConversationMessageId, emoji: string, hasReacted: boolean) => void
  /** Set/clear the team-wide flag (next = the desired flagged state). */
  onToggleFlag?: (messageId: ConversationMessageId, next: boolean) => void
  /** Mark the conversation unread from this message. */
  onMarkUnread?: (messageId: ConversationMessageId) => void
  /** Visitor-only: open the picker to share an existing post in the conversation. */
  onSharePost?: (message: AgentConversationMessageDTO) => void
  /** Visitor-only: open the full dialog prefilled from this message. */
  onTrackAsPost?: (message: AgentConversationMessageDTO) => void
  /** Internal-note only: act on the AI's `suggest_post` suggestion — opens the
   *  convert dialog seeded with the suggested board/title/content. */
  onTrackSuggestion?: (message: AgentConversationMessageDTO) => void
  /** An AI agent reply only, for a teammate who can save a Q&A: open the Q&A
   *  dialog prefilled from this reply. */
  onImproveAnswer?: (message: AgentConversationMessageDTO) => void
  /** Open an embedded post in the inbox's in-place `?post=` modal (the host owns
   *  the route-bound navigation so the agent never leaves the conversation). */
  onOpenPost?: (postId: string) => void
  /** Briefly flash this row (deep-link / "Saved for later" jump target). */
  highlighted?: boolean
  /** When true, render external link preview cards below non-note messages. */
  linkPreviews?: boolean
  /** Inbox translation: a fetched translation of a customer's
   *  message while translation is on for the conversation, or the original of
   *  a message that was sent translated (a teammate's reply, or a workflow
   *  message in the customer's language). The bubble shows the message as
   *  sent with a "Show original" toggle. */
  translation?: MessageTranslationDisplay
  /** This message's own interactive-block state (conversation-rows.ts's pure
   *  derivation), when `message.block` is an interactive kind — undefined for
   *  every other message, and for a caller that hasn't threaded a block-states
   *  map through (AgentBlockSummary then falls back to its original
   *  always-live rendering). Read-only: unlike the widget, the admin thread
   *  never lets an agent answer on the customer's behalf here. */
  blockState?: BlockState
  /** CONVERGENCE PHASE 2 provenance: the thread this bubble renders in is a
   *  pair (its messages come from BOTH parents of a conversation↔ticket
   *  pair). When set, a legacy TICKET-parented row carries a muted "via
   *  ticket thread" marker in the attribution line so its origin doesn't
   *  confuse (convergence-ui-spec §2). Never set on a standalone ticket
   *  thread, where every row is ticket-parented and the label would be
   *  noise; internal notes and system events never carry it (their own
   *  markers already say what they are). */
  ticketProvenance?: boolean
  /** The thread is an issue on a code host: its close and reopen notices read "Issue …". */
  issueThread?: boolean
  /** Retry a failed GitHub (thread-channel) send. */
  onRetryChannelDelivery?: (messageId: ConversationMessageId) => void
  /** Author-only, like `canEdit`: add files to the sent message. */
  onAddFiles?: (messageId: ConversationMessageId, files: File[]) => void
  /** Author-only: remove the file at `index` (named `name`) from the message. */
  onRemoveFile?: (messageId: ConversationMessageId, index: number, name: string) => void
}

interface VisitorMessageBubbleProps {
  content: string
  /** Rich TipTap doc (inline images / post embeds). When present it renders in
   *  place of the plain-text `content`; messages without it keep the text path. */
  contentJson?: TiptapContent | null
  /** The message arrived by email. One with no rich document is plain text and
   *  is shown as typed instead of being read as Markdown. */
  viaEmail?: boolean
  /** 'peer' = agent/assistant (left, muted bubble + attribution below);
   *  'self' = the visitor (right, brand bubble). */
  side?: 'peer' | 'self'
  authorName?: string
  /** Attribution label for the visitor's OWN ('self') messages — e.g. a
   *  localized "You". When set (with or without `time`), the self side gets a
   *  right-aligned "You · time" line mirroring the peer side; omit it to keep
   *  the self bubble bare (the live-messenger default). */
  selfLabel?: string
  /** Marks the author as the AI assistant in the attribution line. */
  isAssistant?: boolean
  attachments?: ConversationAttachment[]
  /** The message's id and raw ISO send time — only read when `attachments`
   *  is non-empty, to build the file viewer's whole-conversation gallery
   *  context (`sentAt` is distinct from the already-localized `time` label
   *  below, which the attribution line renders). */
  messageId?: string
  sentAt?: string
  /** KB sources for an AI reply. When present, a collapsed sources trace renders
   *  above the bubble and inline [n] markers in `content` become citation dots. */
  citations?: ConversationMessageCitation[]
  time?: string
  /** Localized "(edited)" mark for a message whose body was edited; omitted
   *  when it never was. */
  editedLabel?: string
  linkPreviews?: boolean
  getAuthHeaders?: () => Record<string, string>
  embedOpenMode?: EmbedOpenMode
  /** Narrow surfaces (the widget): attachment cards render as compact rows.
   *  The wide portal support page leaves this at its default. */
  compact?: boolean
}

function MessageEditForm({
  message,
  mentionItem,
  onCancel,
  onSave,
}: {
  message: AgentConversationMessageDTO
  mentionItem?: MentionItemRef
  onCancel: () => void
  onSave: (draft: { content: string; contentJson: TiptapContent | null }) => Promise<void>
}) {
  const intl = useOptionalIntl()
  const jsonRef = useRef<TiptapContent | null>(message.contentJson)
  const markdownRef = useRef(message.content)
  const [saving, setSaving] = useState(false)
  const [empty, setEmpty] = useState(false)
  const hasAttachments = message.attachments.length > 0
  const saveRef = useRef<() => void>(() => {})

  const save = async () => {
    if (saving) return
    const textEmpty = !markdownRef.current.trim() && isEmptyTiptapDoc(jsonRef.current ?? undefined)
    if (textEmpty && !hasAttachments) return
    setSaving(true)
    try {
      await onSave({
        content: markdownRef.current.trim(),
        contentJson: isEmptyTiptapDoc(jsonRef.current ?? undefined) ? null : jsonRef.current,
      })
    } catch {
      setSaving(false)
    }
  }
  saveRef.current = () => {
    void save()
  }
  // Enter saves, Shift+Enter inserts a line break. The keymap closure is baked
  // in at editor creation, so this callback must stay stable.
  const onSubmit = useCallback(() => saveRef.current(), [])

  return (
    <div
      className="w-[min(32rem,70vw)] rounded-lg border border-border bg-background px-3 py-2 focus-within:border-ring/60"
      data-testid="message-edit-form"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <RichTextEditor
        value={message.contentJson ?? message.content}
        features={message.isInternal ? CONVERSATION_NOTE_FEATURES : CONVERSATION_EDITOR_FEATURES}
        mentionItem={message.isInternal ? mentionItem : undefined}
        borderless
        minHeight="2.5rem"
        autofocus="end"
        placeholder={intl.formatMessage({
          id: 'admin.inbox.messageBubble.editMessage',
          defaultMessage: 'Edit message',
        })}
        className="max-h-64 overflow-y-auto"
        onDocumentChange={(document) => {
          const doc = document.json() as TiptapContent
          const markdown = document.markdown()
          jsonRef.current = doc
          markdownRef.current = markdown
          setEmpty(!markdown.trim() && isEmptyTiptapDoc(doc))
        }}
        onSubmit={onSubmit}
      />
      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="rounded-md px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {intl.formatMessage({ id: 'admin.inbox.messageBubble.cancel', defaultMessage: 'Cancel' })}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || (empty && !hasAttachments)}
          className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
        >
          {saving
            ? intl.formatMessage({
                id: 'admin.inbox.messageBubble.saving',
                defaultMessage: 'Saving…',
              })
            : intl.formatMessage({
                id: 'admin.inbox.messageBubble.saveChanges',
                defaultMessage: 'Save changes',
              })}
        </button>
      </div>
    </div>
  )
}

export const AgentMessageBubble = memo(function AgentMessageBubble({
  message,
  onDelete = () => {},
  canEdit = false,
  canDelete = false,
  onEdit,
  mentionItem,
  onToggleReaction = () => {},
  onToggleFlag = () => {},
  onMarkUnread = () => {},
  onSharePost,
  onTrackAsPost,
  onTrackSuggestion,
  onImproveAnswer,
  onOpenPost,
  highlighted = false,
  linkPreviews = false,
  translation,
  blockState,
  ticketProvenance = false,
  issueThread = false,
  onRetryChannelDelivery,
  onAddFiles,
  onRemoveFile,
}: AgentMessageBubbleProps) {
  const intl = useOptionalIntl()
  // Keep the hover toolbar visible while its emoji popover or overflow menu is
  // open (the pointer leaves the row to interact with the portal'd content).
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  // Outlives the overflow menu, which unmounts on close.
  const fileInputRef = useRef<HTMLInputElement>(null)

  // System events (e.g. "assigned to …") are status notices, not messages:
  // centered, no avatar, no actions.
  if (message.senderType === 'system') {
    return <AdminSystemNotice message={message} issueThread={issueThread} />
  }

  // Visitor messages, agent replies, and internal notes all share one chat-
  // bubble layout + hover toolbar (reactions, flag, mark-unread, delete),
  // via the same `bubbleClasses` tokens VisitorMessageBubble uses below. An
  // internal note keeps 'self' geometry (it renders on the agent's side) but
  // swaps the fill for the amber tint and renders its rich TipTap body
  // through `NoteContent` instead of the reply renderer.
  const isNote = message.isInternal
  const isAgent = message.senderType === 'agent'
  const authorName =
    message.author?.displayName ??
    (isAgent
      ? intl.formatMessage({ id: 'admin.inbox.messageBubble.agent', defaultMessage: 'Agent' })
      : intl.formatMessage({ id: 'admin.inbox.messageBubble.visitor', defaultMessage: 'Visitor' }))
  const isFlagged = message.flaggedAt !== null
  const toolbarPinned = emojiOpen || menuOpen
  // Agent replies, assistant turns, and notes all sit on the agent's side of
  // the thread; only the visitor's own message is the peer.
  const self = isAgent
  const side: BubbleSide = self ? 'self' : 'peer'
  // Notes never get the jumbo-emoji treatment — they keep their own body
  // renderer (mention chips), matching the pre-restyle behavior.
  const jumbo = !isNote && isJumboEmojiMessage(message.content, message.contentJson)
  const richBody = visibleRichBody(message.contentJson)
  const TextBody = isPlainTextEmail(message.viaEmail, richBody) ? PlainTextMessage : MessageMarkdown
  // An email is translated from its plain text, whether or not it also has a
  // rich body, so the translation of any email is plain text as well.
  const TranslationBody = message.viaEmail ? PlainTextMessage : MessageMarkdown
  // An attachment-only message shows its attachments with no empty bubble.
  const hasBody = hasBubbleBody(message.content, richBody) || !!message.block
  // Shown instead of the message's own body: its translation, or its original.
  const shownInstead =
    translation?.[translation.showingOriginal ? 'originalContent' : 'translatedContent'] ?? null
  // "Show original" under a message shown translated (or "Show translation"
  // while its original shows), whatever form the message body takes.
  const translationToggle = translation && (
    <button
      type="button"
      onClick={translation.onToggleOriginal}
      className="mt-0.5 text-[11px] text-muted-foreground/60 underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground"
    >
      {translation.showingOriginal
        ? intl.formatMessage({
            id: 'admin.inbox.messageBubble.showTranslation',
            defaultMessage: 'Show translation',
          })
        : intl.formatMessage(
            {
              id: 'admin.inbox.messageBubble.showOriginal',
              defaultMessage: '{label} · Show original',
            },
            { label: translation.label }
          )}
    </button>
  )
  // "Track as feedback" quick actions only apply to a visitor's own message (not
  // agent replies or internal notes) and only when the host wired them up.
  const showTrackActions =
    message.senderType === 'visitor' && !isNote && !!(onTrackAsPost || onSharePost)
  // Agent-only AI suggestion to track this note as a post (populated only on
  // internal notes the AI wrote via `suggest_post`); the chip is the one-click
  // entry into the convert dialog. Captured as a const so the click handler can
  // safely pass the narrowed (non-null) value into `onTrackSuggestion`.
  const suggestion = isNote ? message.postSuggestion : null
  // Agent-only pointer to a Quackback AI write-tool proposal awaiting approval
  // (populated only on the internal note that announced it); the card fetches
  // the live pending-action row itself, so this only needs to render once.
  const pendingAction = isNote ? message.assistantPendingAction : null

  return (
    <div
      // The scroll/flash target for "jump to message" deep-links.
      data-message-id={message.id}
      // Named group ("message") scopes the hover toolbar to this row only —
      // an unnamed `group` here would also satisfy every citation dot's own
      // `group-hover:` (AssistantAnswer's CitationDot, nested inside this
      // row), popping every citation's hovercard open at once instead of
      // just the one under the pointer.
      className={cn('group/message flex gap-2 py-1.5', self ? 'flex-row-reverse' : 'flex-row')}
    >
      <Avatar
        src={message.author?.avatarUrl ?? null}
        name={authorName}
        className="mt-0.5 size-7 shrink-0 text-xs"
      />

      {/* flex-1 gives the column a definite width; without it the column
          shrink-wraps its content and the bubble's percentage max-width
          resolves against an indefinite box, collapsing short plain-text
          messages to min-content (one character per line). */}
      <div className={cn('flex min-w-0 flex-1 flex-col', self ? 'items-end' : 'items-start')}>
        {message.isAssistant && message.citations.length > 0 && (
          <AssistantSourcesTrace citations={message.citations} />
        )}

        {/* The bubble and its hover toolbar share this positioning context so
            the toolbar anchors to the bubble's corner, not the row. The width
            cap lives HERE (a direct child of the definite-width column) and the
            bubble fills it — see the flex-1 comment above. */}
        <div className="relative w-fit max-w-[85%]">
          {editing && onEdit ? (
            <MessageEditForm
              message={message}
              mentionItem={mentionItem}
              onCancel={() => setEditing(false)}
              onSave={async (draft) => {
                await onEdit(message.id, draft)
                setEditing(false)
              }}
            />
          ) : (
            <>
              {hasBody && (
                // Text people wrote takes its own direction (dir="auto"), so an
                // English message reads left to right on a right-to-left page.
                <div
                  dir="auto"
                  className={cn(
                    jumbo
                      ? 'max-w-full'
                      : cn(
                          bubbleClasses(side, {
                            note: isNote,
                            agentSelf: true,
                            assistant: message.isAssistant,
                          }),
                          'max-w-full'
                        ),
                    // Animated flash for motion users; a static brand ring as the
                    // reduced-motion equivalent (no background fight with the fill).
                    highlighted &&
                      'motion-safe:animate-flash-highlight motion-reduce:ring-2 motion-reduce:ring-inset motion-reduce:ring-primary/50'
                  )}
                >
                  {isNote ? (
                    <NoteContent
                      content={message.content}
                      contentJson={richBody}
                      className="text-sm text-foreground/90"
                    />
                  ) : jumbo ? (
                    // A lone-emoji message renders large (Slack/iMessage style).
                    <div className={JUMBO_EMOJI_CLASS}>{message.content}</div>
                  ) : shownInstead !== null ? (
                    <>
                      <TranslationBody text={shownInstead} />
                      {translationToggle}
                    </>
                  ) : richBody ? (
                    // Rich reply (inline embeds / images). No mention overlay — replies
                    // carry no @-mentions, unlike internal notes. An embedded post opens
                    // in the admin `?post=` modal rather than navigating away.
                    <>
                      <EmbedHydration openMode="modal" onOpenInModal={onOpenPost}>
                        <RichTextContent
                          content={richBody}
                          toHtml={generateEmailContentHTML}
                          className={cn(
                            'text-sm leading-relaxed',
                            bubbleContentTextClass(side, { agentSelf: true })
                          )}
                        />
                      </EmbedHydration>
                      {translationToggle}
                    </>
                  ) : message.isAssistant ? (
                    // Quackback AI's reply: render the same markdown + inline citations the
                    // customer sees, so the agent has full context — uncited replies
                    // don't show raw markdown. No explicit text color: it inherits
                    // the bubble's `text-primary-foreground` from `bubbleClasses`.
                    <>
                      <AssistantAnswer text={message.content} citations={message.citations} />
                      {translationToggle}
                    </>
                  ) : (
                    message.content && (
                      <>
                        <TextBody text={message.content} />
                        {translationToggle}
                      </>
                    )
                  )}
                  {linkPreviews && !isNote && (
                    <LinkPreviews content={message.content} contentJson={message.contentJson} />
                  )}
                  {message.block && <AgentBlockSummary block={message.block} state={blockState} />}
                </div>
              )}

              {/* Hover toolbar: inbox affordances. Anchored to the bubble's
              inner-facing top corner (the side facing the thread's center) so
              it never gets clipped by the column edge or lands on top of the
              avatar. */}
              <div
                className={cn(
                  'absolute -top-3 z-10 flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 shadow-sm transition-opacity',
                  // With no bubble the anchor is the attachments' outer edge, so
                  // the toolbar opens toward the thread rather than off the column.
                  hasBody ? (self ? 'start-2' : 'end-2') : self ? 'end-0' : 'start-0',
                  toolbarPinned ? 'opacity-100' : 'opacity-0 group-hover/message:opacity-100'
                )}
              >
                <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      aria-label={intl.formatMessage({
                        id: 'admin.inbox.messageBubble.addReaction',
                        defaultMessage: 'Add reaction',
                      })}
                    >
                      <FaceSmileIcon className="h-4 w-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-auto p-1">
                    <div className="flex gap-0.5">
                      {REACTION_EMOJIS.map((emoji) => {
                        const has = message.reactions.some((r) => r.emoji === emoji && r.hasReacted)
                        return (
                          <button
                            key={emoji}
                            type="button"
                            aria-label={intl.formatMessage(
                              {
                                id: 'admin.inbox.messageBubble.reactWith',
                                defaultMessage: 'React with {emoji}',
                              },
                              { emoji }
                            )}
                            aria-pressed={has}
                            onClick={() => {
                              onToggleReaction(message.id, emoji, has)
                              setEmojiOpen(false)
                            }}
                            className={cn(
                              'flex size-8 items-center justify-center rounded text-lg leading-none hover:bg-muted',
                              has && 'bg-primary/10'
                            )}
                          >
                            {emoji}
                          </button>
                        )
                      })}
                    </div>
                  </PopoverContent>
                </Popover>

                <button
                  type="button"
                  onClick={() => onToggleFlag(message.id, !isFlagged)}
                  className={cn(
                    'flex size-7 items-center justify-center rounded transition-colors hover:bg-muted',
                    isFlagged ? 'text-amber-500' : 'text-muted-foreground hover:text-foreground'
                  )}
                  aria-label={
                    isFlagged
                      ? intl.formatMessage({
                          id: 'admin.inbox.messageBubble.removeFlag',
                          defaultMessage: 'Remove flag',
                        })
                      : intl.formatMessage({
                          id: 'admin.inbox.messageBubble.flagMessage',
                          defaultMessage: 'Flag message',
                        })
                  }
                  aria-pressed={isFlagged}
                >
                  {isFlagged ? (
                    <BookmarkSolidIcon className="h-4 w-4" />
                  ) : (
                    <BookmarkIcon className="h-4 w-4" />
                  )}
                </button>

                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      aria-label={intl.formatMessage({
                        id: 'admin.inbox.messageBubble.moreActions',
                        defaultMessage: 'More actions',
                      })}
                    >
                      <EllipsisVerticalIcon className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onMarkUnread(message.id)}>
                      <EnvelopeIcon className="h-4 w-4" />{' '}
                      {intl.formatMessage({
                        id: 'admin.inbox.messageBubble.markUnread',
                        defaultMessage: 'Mark unread',
                      })}
                    </DropdownMenuItem>
                    {canEdit && onEdit && (
                      <DropdownMenuItem onClick={() => setEditing(true)}>
                        <PencilIcon className="h-4 w-4" />{' '}
                        {intl.formatMessage({
                          id: 'admin.inbox.messageBubble.editMessage',
                          defaultMessage: 'Edit message',
                        })}
                      </DropdownMenuItem>
                    )}
                    {canEdit && onAddFiles && onRemoveFile && (
                      <MessageFileMenuItems
                        attachments={message.attachments}
                        onAddFiles={() => fileInputRef.current?.click()}
                        onRemoveFile={(index, name) => onRemoveFile(message.id, index, name)}
                      />
                    )}
                    {onImproveAnswer && (
                      <DropdownMenuItem onClick={() => onImproveAnswer(message)}>
                        <LightBulbIcon className="h-4 w-4" />{' '}
                        <FormattedMessage
                          id="automation.knowledge.improveAnswer.action"
                          defaultMessage="Improve answer"
                        />
                      </DropdownMenuItem>
                    )}
                    {canDelete && (
                      <DropdownMenuItem variant="destructive" onClick={() => onDelete(message.id)}>
                        <TrashIcon className="h-4 w-4" />{' '}
                        {intl.formatMessage({
                          id: 'admin.inbox.messageBubble.delete',
                          defaultMessage: 'Delete',
                        })}
                      </DropdownMenuItem>
                    )}
                    {showTrackActions && (
                      <>
                        <DropdownMenuSeparator />
                        {onSharePost && (
                          <DropdownMenuItem onClick={() => onSharePost(message)}>
                            <ChatBubbleLeftRightIcon className="h-4 w-4" />{' '}
                            {intl.formatMessage({
                              id: 'admin.inbox.messageBubble.shareAPost',
                              defaultMessage: 'Share a post…',
                            })}
                          </DropdownMenuItem>
                        )}
                        {onTrackAsPost && (
                          <DropdownMenuItem onClick={() => onTrackAsPost(message)}>
                            <AdjustmentsHorizontalIcon className="h-4 w-4" />{' '}
                            {intl.formatMessage({
                              id: 'admin.inbox.messageBubble.trackAsFeedback',
                              defaultMessage: 'Track as feedback…',
                            })}
                          </DropdownMenuItem>
                        )}
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </>
          )}
        </div>

        {canEdit && onAddFiles && (
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (files.length > 0) onAddFiles(message.id, files)
            }}
          />
        )}

        {/* Attachments render BELOW the bubble fill, not inside it, so a card
            reads the same on a gold visitor bubble as on a grey agent one. */}
        {message.attachments.length > 0 && (
          <AttachmentList
            attachments={message.attachments}
            context={{ senderName: authorName, sentAt: message.createdAt, messageId: message.id }}
            align={self ? 'end' : 'start'}
            note={isNote}
          />
        )}

        {/* Note-only follow-ups render as their own cards below the bubble
            (they already carry their own border/fill) rather than nested
            inside the note's amber surface. */}
        {isNote && suggestion && onTrackSuggestion && (
          <div className="flex max-w-[85%] flex-wrap items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              <LightBulbIcon className="h-3.5 w-3.5" />{' '}
              {intl.formatMessage({
                id: 'admin.inbox.messageBubble.aiSuggestsTrackingThis',
                defaultMessage: 'AI suggests tracking this as a post',
              })}
            </span>
            <button
              type="button"
              onClick={() => onTrackSuggestion(message)}
              className="ms-auto inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />{' '}
              {intl.formatMessage({
                id: 'admin.inbox.messageBubble.trackAsFeedbackShort',
                defaultMessage: 'Track as feedback',
              })}
            </button>
          </div>
        )}
        {isNote && pendingAction && (
          <div className="max-w-[85%]">
            <PendingActionCard
              pendingActionId={pendingAction.pendingActionId}
              summary={pendingAction.summary}
            />
          </div>
        )}

        {message.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {message.reactions.map((r) => (
              <ReactionChip
                key={r.emoji}
                emoji={r.emoji}
                count={r.count}
                hasReacted={r.hasReacted}
                reactors={r.reactors}
                onToggle={() => onToggleReaction(message.id, r.emoji, r.hasReacted)}
              />
            ))}
          </div>
        )}

        {/* An email longer than a message holds: say so, and where the rest is. */}
        {message.emailBodyCut && (
          <p className="mt-1 px-1 text-[11px] text-muted-foreground">
            {message.emailBodyCut === 'attached'
              ? intl.formatMessage({
                  id: 'admin.inbox.messageBubble.emailCutAttached',
                  defaultMessage: 'Too long to show in full. The whole email is attached.',
                })
              : message.emailBodyCut === 'html'
                ? intl.formatMessage({
                    id: 'admin.inbox.messageBubble.emailCutHtml',
                    defaultMessage: 'Too long to show in full. The rest was left out.',
                  })
                : intl.formatMessage({
                    id: 'admin.inbox.messageBubble.emailCutDropped',
                    defaultMessage: 'Too long to show in full. The rest was not kept.',
                  })}
          </p>
        )}

        {/* Attribution below the bubble, matching VisitorMessageBubble: name
            (assistant messages get a subtle sparkle before it), Internal-note badge, via-email icon, time, and the
            flagged bookmark glyph — flag state is a meta-line glyph now, not
            a row tint. */}
        <div
          className={cn(
            'mt-1 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground/70',
            self && 'flex-row-reverse'
          )}
        >
          <span className="flex min-w-0 items-center gap-1">
            {message.isAssistant && <SparklesIcon className="h-3 w-3 shrink-0" aria-hidden />}
            <span className="truncate">{authorName}</span>
          </span>
          <ViaApiBadge author={message.author} />
          {isNote && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              <PencilSquareIcon className="h-3 w-3" />{' '}
              {intl.formatMessage({
                id: 'admin.inbox.messageBubble.internalNote',
                defaultMessage: 'Internal note',
              })}
            </span>
          )}
          {message.viaEmail && (
            <EnvelopeIcon
              className="h-3 w-3 shrink-0"
              aria-label={intl.formatMessage({
                id: 'admin.inbox.messageBubble.receivedByEmail',
                defaultMessage: 'Received by email',
              })}
              title={intl.formatMessage({
                id: 'admin.inbox.messageBubble.receivedByEmail',
                defaultMessage: 'Received by email',
              })}
            />
          )}
          {/* Pair-thread provenance (convergence Phase 2): a legacy
              ticket-parented row inside a mixed-parent pair view. Muted text,
              not a chip — it answers "why does this read differently", nothing
              more. */}
          {ticketProvenance && message.ticketId && !isNote && (
            <span className="shrink-0">
              {intl.formatMessage({
                id: 'admin.inbox.messageBubble.viaTicketThread',
                defaultMessage: '· via ticket thread',
              })}
            </span>
          )}
          <MessageTime iso={message.createdAt} />
          {message.editedAt && <EditedAt iso={message.editedAt} />}
          {isAgent && !isNote && message.channelDelivery ? (
            <ChannelDeliveryTicks
              delivery={message.channelDelivery}
              onRetry={
                onRetryChannelDelivery &&
                message.channelDelivery.status === 'failed' &&
                message.channelDelivery.channel === 'github'
                  ? () => onRetryChannelDelivery(message.id)
                  : undefined
              }
            />
          ) : null}
          {isFlagged && (
            <span
              className="inline-flex items-center gap-1"
              title={intl.formatMessage({
                id: 'admin.inbox.messageBubble.flagged',
                defaultMessage: 'Flagged',
              })}
            >
              <img alt="" src="/illustrations/ribbon.svg" className="size-4" />
              <span className="sr-only sm:not-sr-only">
                {intl.formatMessage({ id: 'admin.inbox.bookmark.saved', defaultMessage: 'Saved' })}
              </span>
            </span>
          )}
        </div>
      </div>
    </div>
  )
})

/**
 * A single visitor-facing message: a rounded bubble — muted on the left for the
 * team and assistant with a small attribution line below ("Name · time", or
 * "✨ Name AI · time" for the assistant), brand-colored on the right for the
 * visitor — matching the modern messenger bubble language. Lone-emoji messages
 * render large without a bubble.
 */
export function VisitorMessageBubble({
  content,
  contentJson,
  viaEmail = false,
  side = 'peer',
  authorName,
  selfLabel,
  isAssistant = false,
  attachments,
  messageId,
  sentAt,
  citations,
  time,
  editedLabel,
  linkPreviews = false,
  getAuthHeaders,
  embedOpenMode = 'newTab',
  compact = false,
}: VisitorMessageBubbleProps) {
  const self = side === 'self'
  const jumbo = isJumboEmojiMessage(content, contentJson)
  const richBody = visibleRichBody(contentJson)
  // An attachment-only message shows its attachments with no empty bubble.
  const hasBody = hasBubbleBody(content, richBody)
  // Quackback AI's turns render as Markdown, with
  // inline citation dots + a sources trace only when the answer was grounded.
  const isAiReply = !self && isAssistant
  const cited = isAiReply && citations && citations.length > 0 ? citations : null
  return (
    <div
      // The scroll/flash target for "jump to message" deep-links, matching
      // the admin thread's AgentMessageBubble root.
      data-message-id={messageId}
      className={self ? 'flex flex-col items-end' : 'flex flex-col items-start'}
    >
      {cited && <AssistantSourcesTrace citations={cited} />}
      {hasBody && (
        <div className={cn('written', jumbo ? 'max-w-[85%]' : bubbleClasses(side))}>
          {jumbo ? (
            // A lone-emoji message renders large (no bubble chrome).
            <div className={JUMBO_EMOJI_CLASS}>{content}</div>
          ) : richBody ? (
            // Rich message (inline images / post embeds): hydrate embed cards into
            // the static rendered HTML, matching the changelog/inbox surfaces. The
            // widget's iframe origin may differ from the portal's, so an embedded
            // post opens its absolute URL in a new tab there.
            <EmbedHydration openMode={embedOpenMode} getAuthHeaders={getAuthHeaders}>
              <RichTextContent
                content={richBody}
                toHtml={generateEmailContentHTML}
                className={cn('text-sm leading-relaxed', bubbleContentTextClass(side))}
              />
            </EmbedHydration>
          ) : (
            content &&
            (isAiReply ? (
              <AssistantAnswer text={content} citations={cited ?? []} />
            ) : isPlainTextEmail(viaEmail, richBody) ? (
              <PlainTextMessage text={content} />
            ) : (
              <MessageMarkdown text={content} />
            ))
          )}
          {linkPreviews && (
            <LinkPreviews
              content={content}
              contentJson={contentJson}
              getAuthHeaders={getAuthHeaders}
            />
          )}
        </div>
      )}

      {/* Attachments render BELOW the bubble fill, not inside it — same rule
          as the admin thread's AgentMessageBubble, so a file card reads the
          same on the visitor's own gold bubble as on a peer's grey one. */}
      {attachments && attachments.length > 0 && (
        <AttachmentList
          attachments={attachments}
          context={{ senderName: authorName, sentAt, messageId }}
          compact={compact}
          align={self ? 'end' : 'start'}
        />
      )}

      {/* Attribution below the bubble. Peer (team/assistant) shows name · time;
          the assistant's name gets a subtle sparkle + "AI" suffix as one
          cohesive label (skipped when the name already ends in "AI": "Acme AI",
          "Acme ai", "AcmeAI"). Self (the visitor) shows "You · time" only when
          a `selfLabel` is supplied (ticket surfaces opt in; the live messenger
          leaves its own bubbles bare). */}
      {!self && (authorName || time) && (
        <div className="mt-1 px-1">
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground/70">
            {isAssistant && <SparklesIcon className="h-3 w-3 shrink-0" aria-hidden />}
            <span className="written">
              {authorName}
              {isAssistant && !/(?:\b[Aa][Ii]|[a-z]AI)$/.test(authorName ?? '') ? ' AI' : ''}
            </span>
            {time && (
              <>
                {' · '}
                {time}
              </>
            )}
            {editedLabel && (
              <>
                {' '}
                <EditedMark label={editedLabel} />
              </>
            )}
          </p>
        </div>
      )}
      {self && selfLabel && (
        <div className="mt-1 px-1">
          <p className="text-[11px] text-muted-foreground/70">
            {selfLabel}
            {time && (
              <>
                {' · '}
                {time}
              </>
            )}
            {editedLabel && (
              <>
                {' '}
                <EditedMark label={editedLabel} />
              </>
            )}
          </p>
        </div>
      )}
    </div>
  )
}
