/**
 * The unified agent-facing thread (UNIFIED-INBOX-SPEC.md §2.5): one container
 * for both a conversation and a ticket, built on the shared thread core
 * (thread.tsx) + AgentMessageBubble + the events reducer. A `ThreadCapabilities`
 * object (thread-capabilities.ts), derived from `item.kind` (and a ticket's
 * `type`), gates every conversation-only extra — macros, CSAT, typing, convert-
 * to-post, end-conversation, link previews, inbox translation, deep-link jump,
 * the composer's emoji picker — while the inbox message actions (reactions,
 * flags, mark-unread, delete) and the reply/note composer stay on for both
 * kinds (a back_office/tracker ticket forces note-only). The conversation path
 * is unchanged data-wise (same queries/mutations/caches as before the fold);
 * the ticket path is new, mirroring it one-for-one against the ticket domain's
 * equivalents. The route keeps the list/nav chrome, the inbox SSE wiring, and
 * (until M5) the ticket-only detail panel rendered beside this component.
 */
import {
  COMPOSER_WORDS,
  STATUS_LABELS,
  formatLabel,
  closeActionWords,
  closeFailureWords,
  closeToastWords,
  replyPlaceholderWords,
} from '@/components/admin/conversation/inbox-labels'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  memo,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useRouteContext } from '@tanstack/react-router'
import type { ScrollToOptions } from '@tanstack/react-virtual'
import { canDeleteAgentMessage, canEditAgentMessage } from '@/components/conversation/message-edit'
import {
  PaperAirplaneIcon,
  PaperClipIcon,
  LockClosedIcon,
  ChevronLeftIcon,
  ChevronDownIcon,
  EllipsisHorizontalIcon,
  XMarkIcon,
  CheckIcon,
  BookmarkIcon as BookmarkSolidIcon,
} from '@heroicons/react/24/solid'
import {
  ChatBubbleLeftRightIcon,
  BookmarkIcon,
  MoonIcon,
  TicketIcon,
  NoSymbolIcon,
  LinkIcon,
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  UserPlusIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline'
import { LanguageIcon } from '@heroicons/react/16/solid'
import { toast } from 'sonner'
import {
  createId,
  toUuid,
  type ConversationId,
  type ConversationMessageId,
  type PrincipalId,
  type TicketId,
  type TicketStatusId,
} from '@quackback/ids'
import {
  sendAgentMessageFn,
  addConversationNoteFn,
  deleteConversationMessageFn,
  editConversationMessageFn,
  addMessageReactionFn,
  removeMessageReactionFn,
  setMessageFlagFn,
  markConversationUnreadFromMessageFn,
  exportConversationTranscriptFn,
  snoozeConversationFn,
  setConversationStatusFn,
} from '@/lib/server/functions/conversation'
import { isMissingRequiredAttributesMessage } from '@/lib/shared/conversation/attribute-values'
import {
  channelShowsEndConversation,
  githubIssuePeopleFromMessages,
  isNativeIssueChannel,
} from '@/lib/shared/channels'
import {
  sendTicketMessageFn,
  addTicketNoteFn,
  listTicketMessagesFn,
  markTicketUnreadFromMessageFn,
  markTicketReadFn,
  setTicketStatusFn,
  exportTicketTranscriptFn,
} from '@/lib/server/functions/tickets'
import { blockPersonFn, unblockPersonFn } from '@/lib/server/functions/blocking'
import { useInboxTranslation } from '@/lib/client/hooks/use-inbox-translation'
import {
  isTranslationUnavailableMessage,
  isTranslationRichContentMessage,
} from '@/lib/shared/conversation/translation'
import { removeConversationSlaFn } from '@/lib/server/functions/sla'
import type {
  ConversationAttachment,
  ConversationMessageDTO,
  AgentConversationMessageDTO,
  ConversationDTO,
} from '@/lib/shared/conversation/types'
import {
  isHiddenTicketLink,
  type InboxItemRef,
  type LinkedTicketSummary,
} from '@/lib/shared/inbox/items'
import { isNotFoundError } from '@/lib/shared/errors'
import type { TicketDTO } from '@/lib/server/domains/tickets'
import {
  formatTicketNumber,
  resolveDefaultClosedStatusId,
  resolveResolvedStatusId,
} from '@/lib/shared/tickets'
import { AgentMessageBubble, UnreadDivider } from '@/components/conversation/message-bubble'
import {
  canImproveAnswer,
  improveAnswerSeed,
  type ImproveAnswerSeed,
} from '@/components/conversation/improve-answer'
import {
  ConversationGalleryContext,
  useGalleryValue,
} from '@/components/shared/files/conversation-gallery'
import { computeBlockStates } from '@/components/shared/conversation/conversation-rows'
import {
  ThreadViewport,
  useMarkReadOnIncoming,
  useOlderMessages,
  useThreadVirtualizer,
  useTypingSender,
} from '@/components/conversation/thread'
import {
  appendSentAgentMessage,
  appendSentTicketMessage,
  prependOlderAgentMessages,
  prependOlderTicketMessages,
  removeAgentThreadMessage,
  removeTicketThreadMessage,
  toggleReactionLocal,
  updateAgentThreadMessage,
  updateTicketThreadMessage,
  type AgentThreadCache,
  type TicketThreadCache,
} from '@/components/conversation/events-reducer'
import {
  CONVERSATION_CAPABILITIES,
  ticketCapabilities,
  type ThreadCapabilities,
} from '@/components/conversation/thread-capabilities'
import { conversationKeys } from '@/components/conversation/query-keys'
import { MacroPicker } from '@/components/conversation/macro-picker'
import { WorkflowRunPicker } from '@/components/conversation/workflow-run-picker'
import { PriorityControl } from '@/components/admin/conversation/priority-control'
import { AssigneeControl } from '@/components/admin/conversation/assignee-control'
import { ChannelBadge } from '@/components/admin/conversation/channel-badge'
import { SlaChip } from '@/components/admin/conversation/sla-chip'
import { ConversationTagsEditor } from '@/components/admin/conversation/conversation-tags-editor'
import { StatusControl } from '@/components/admin/conversation/status-control'
import {
  TicketTypeBadge,
  TicketStageChip,
  TicketStatusChip,
} from '@/components/admin/inbox/ticket-chips'
import {
  TicketStatusControl,
  TicketAssigneeControl,
  TicketPriorityControl,
} from '@/components/admin/inbox/ticket-controls'
import { routingMessages as R } from '@/components/admin/inbox/routing-messages'
import { InboxDetailPanel } from '@/components/admin/inbox/inbox-detail-panel'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { CreateTicketDialog } from '@/components/admin/inbox/create-ticket-dialog'
import { TicketTitleEditor } from '@/components/admin/inbox/ticket-title-editor'
import { useMessageFileChanges } from '@/components/conversation/message-file-actions'
import { ConvertToPostDialog } from '@/components/admin/conversation/convert-to-post-dialog'
import { EndConversationDialog } from '@/components/admin/conversation/end-conversation-dialog'
import { AddParticipantDialog } from '@/components/conversation/add-participant-dialog'
import { SharePostDialog } from '@/components/admin/conversation/share-post-dialog'
import { usePersonBlockStatus } from '@/components/admin/users/block-person-status'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { RequiredAttributesDialog } from '@/components/admin/conversation/required-attributes-dialog'
import { downloadTranscriptFile } from '@/components/admin/conversation/export-transcript-button'
import {
  RichTextEditor,
  type EditorDocument,
  type RichTextEditorHandle,
} from '@/components/ui/rich-text-editor'
import {
  CONVERSATION_EDITOR_FEATURES,
  CONVERSATION_NOTE_FEATURES,
} from '@/components/conversation/conversation-editor-features'
import { ComposerAttachmentTray } from '@/components/shared/composer-attachment-tray'
import { LinkPreviews } from '@/components/shared/link-preview-card'
import { conversationInboxQueries } from '@/lib/client/queries/conversation-inbox'
import { conversationPanelQueries } from '@/lib/client/queries/conversation-panels'
import { inboxQueries, ticketKeys, ticketQueries } from '@/lib/client/queries/inbox'
import { useSetTicketStatus } from '@/lib/client/mutations/inbox'
import {
  buildAdminConversationRows,
  type AdminConversationRow,
} from '@/lib/client/conversation/admin-conversation-rows'
import { applyConversationReadToLists } from '@/lib/client/conversation/inbox-read'
import type { JSONContent } from '@tiptap/core'
import type { TiptapContent } from '@/lib/shared/db-types'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { useConversationTyping } from '@/lib/client/hooks/use-conversation-typing'
import { useAgentFileUpload } from '@/lib/client/hooks/use-file-upload'
import { useConversationComposerAttachments } from '@/lib/client/hooks/use-conversation-composer-attachments'
import { useCopilotInsert } from '@/lib/client/hooks/use-copilot-insert'
import { useComposerFocus } from '@/lib/client/hooks/use-composer-focus'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  EMPTY_DRAFT,
  answerToDraft,
  appendAnswerToDraft,
  appendTextToDraft,
  type ComposerDraft,
} from './composer-draft'
import {
  createComposerDrafts,
  isEmptyDraft,
  useComposerDraftValue,
  useDebouncedDraftText,
  type ComposerDrafts,
} from './composer-drafts'
import { ComposerAiActions, type ComposerMode } from './composer-ai-actions'
import { TypingDots } from '@/components/shared/typing-dots'
import { EmojiPicker } from '@/components/shared/emoji-picker'
import { Avatar } from '@/components/ui/avatar'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/shared/empty-state'
import { Button } from '@/components/ui/button'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { SnoozeNaturalInput } from '@/components/conversation/snooze-natural-input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn, tomorrowAt, inHours, nextMondayAt } from '@/lib/shared/utils'
import { useFeatureFlag, usePrincipalId, usePermissions } from '@/lib/client/hooks/use-root-context'
import { useStableCallback } from '@/lib/client/hooks/use-stable-callback'
import { toastError } from '@/lib/client/error-notice'
import { CsatBadge } from '@/components/admin/inbox/csat-summary'

// "Jump to message" tuning: how long the flash plays (must match the
// flash-highlight keyframe duration) and how many older pages we'll auto-pull
// chasing a deep-linked message before giving up. Conversation-only
// (`capabilities.deepLinkJump`) — a ticket selection never carries a `?m=`.
const FLASH_MS = 2200
// Improve answer's Q&A dialog loads only when a teammate uses the action, from
// Training's libraries chunk, which holds the same dialog.
const ImproveAnswerDialog = lazy(() =>
  import('@/components/admin/automation/knowledge/knowledge-libraries').then((m) => ({
    default: m.ImproveAnswerDialog,
  }))
)
const MAX_JUMP_PAGES = 20

// Placeholder ids for the query that isn't active for the current item kind —
// `enabled: false` means the query never runs, so these never reach the
// server; they only exist to satisfy the branded-id parameter types.
const INACTIVE_CONVERSATION_ID = '' as ConversationId
const INACTIVE_TICKET_ID = '' as TicketId

/** Why a tracker's Reply all takes no files. */
const REPLY_ALL_NO_FILES = {
  id: 'admin.inbox.agentConversationThread.replyAllNoFiles',
  defaultMessage: "Reply all can't include files.",
}
/** A tracker has no requester of its own: Reply all reaches each linked ticket's. */
const REPLY_ALL_PLACEHOLDER = {
  id: 'admin.inbox.agentConversationThread.replyAllPlaceholder',
  defaultMessage: "Reply to every linked ticket's requester…",
}

/**
 * The thread's imperative seam for the inbox's keyboard-first actions
 * (`r` / `n` and their command-palette rows). The host owns neither the
 * composer's mode nor its editor, so "put the cursor in the note composer" has
 * to be asked for rather than reached for.
 */
export interface ThreadComposerHandle {
  /**
   * Switch to `mode` if needed and focus its composer. A thread that cannot
   * reply (back_office/tracker tickets, §2.5) has only the note composer, so
   * a 'reply' request lands there instead of leaving focus nowhere.
   */
  focusComposer: (mode: ComposerMode) => void
  /**
   * Open the reply composer's macro picker (the inbox's `m` shortcut and its
   * palette row). No-op where no picker renders: note-only threads, or a
   * thread currently in note mode is switched back to reply first.
   */
  openMacros: () => void
}

/** The thread's scroll seam into its message list, which owns the virtualizer. */
interface ThreadMessagesHandle {
  scrollToIndex: (index: number, options: ScrollToOptions) => void
}

/**
 * The virtualized message list and its scroll-to-latest pill. The virtualizer
 * re-renders whatever component calls it on every measurement and scroll;
 * owning it here keeps those re-renders to the list instead of the whole
 * thread (header, composer, detail panel).
 */
function ThreadMessages({
  rows,
  renderRow,
  lastMessageId,
  skipInitialScroll,
  handleRef,
}: {
  rows: AdminConversationRow[]
  renderRow: (row: AdminConversationRow) => ReactNode
  lastMessageId: string | undefined
  skipInitialScroll: () => boolean
  handleRef: RefObject<ThreadMessagesHandle | null>
}) {
  const intl = useOptionalIntl()
  const scrollRef = useRef<HTMLDivElement>(null)
  // Mounted once the thread has loaded, so there is nothing left to wait for.
  const virtualizer = useThreadVirtualizer({
    rows,
    scrollRef,
    estimateSize: 72,
    loading: false,
    skipInitialScroll,
  })
  useImperativeHandle(
    handleRef,
    () => ({ scrollToIndex: (index, options) => virtualizer.scrollToIndex(index, options) }),
    [virtualizer]
  )

  // Scroll-to-bottom pill state. `atEnd` reads the live virtualizer offset, which
  // lags one frame behind a programmatic/follow scroll, so to flag "new messages
  // below" we compare against the PREVIOUS render's at-end state (wasAtEndRef),
  // not the live value (which momentarily reads false right after any append).
  const atEnd = virtualizer.isAtEnd()
  const [hasNewBelow, setHasNewBelow] = useState(false)
  const wasAtEndRef = useRef(true)
  const prevLastIdRef = useRef(lastMessageId)

  // Rotation and draft growth can shrink the viewport without adding a row
  // or changing the virtual range. Remember where the reader was before
  // the resize, when the bottom was still visible.
  useLayoutEffect(() => {
    const viewport = scrollRef.current
    if (!viewport) return
    let height = viewport.clientHeight
    const atBottom = () => viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1
    let pinned = atBottom()
    const track = () => {
      pinned = atBottom()
    }
    const observer = new ResizeObserver(() => {
      const next = viewport.clientHeight
      if (next > 0 && next < height && pinned && !skipInitialScroll()) virtualizer.scrollToEnd()
      height = next
      if (next >= viewport.scrollHeight) pinned = true
    })
    observer.observe(viewport)
    viewport.addEventListener('scroll', track)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', track)
    }
  }, [skipInitialScroll, virtualizer])

  // Surface the "new messages" pill when a message lands while the agent was
  // scrolled up. Declared BEFORE the at-end effect on purpose: React runs effects
  // in declaration order, so this reads wasAtEndRef while it still holds the
  // PREVIOUS render's value (before the at-end effect overwrites it), which keeps
  // the pill from flashing when followOnAppend re-pins us on a received message.
  useEffect(() => {
    if (lastMessageId && lastMessageId !== prevLastIdRef.current && !wasAtEndRef.current) {
      setHasNewBelow(true)
    }
    prevLastIdRef.current = lastMessageId
  }, [lastMessageId])
  useEffect(() => {
    if (atEnd) setHasNewBelow(false)
    wasAtEndRef.current = atEnd
  }, [atEnd])

  // Keep a little reading space even when a wrapped header and the composer
  // take up most of a landscape phone. The outer pane can scroll if needed.
  return (
    <div className="relative flex min-h-0 flex-1 flex-col short:min-h-24">
      <ThreadViewport
        virtualizer={virtualizer}
        rows={rows}
        renderRow={renderRow}
        viewportRef={scrollRef}
        className="min-h-0 flex-1"
        rowClassName="px-5 py-1.5"
      />

      {/* Scroll-to-bottom pill: shown when scrolled up off the newest
          message; highlighted (primary + dot) when a message arrived while
          the agent was away from the bottom. */}
      {!atEnd && (
        <button
          type="button"
          onClick={() => {
            setHasNewBelow(false)
            virtualizer.scrollToIndex(rows.length - 1, { align: 'end', behavior: 'smooth' })
          }}
          className={cn(
            'absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-md transition-colors',
            hasNewBelow
              ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
              : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
          )}
          aria-label={
            hasNewBelow
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.newMessagesJump',
                  defaultMessage: 'New messages, jump to latest',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.jumpToLatest',
                  defaultMessage: 'Jump to latest',
                })
          }
        >
          {hasNewBelow && (
            <>
              <span className="size-1.5 rounded-full bg-primary-foreground" />
              <span>
                {intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.newMessages',
                  defaultMessage: 'New messages',
                })}
              </span>
            </>
          )}
          <ChevronDownIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/** The doc a composer holds before anything is written: no content, or one empty paragraph. */
function isBlankComposerDoc(doc: JSONContent | TiptapContent | null | undefined): boolean {
  const content = doc?.content
  if (!content || content.length === 0) return true
  return content.length === 1 && content[0].type === 'paragraph' && !content[0].content?.length
}

export function AgentConversationThread({
  item,
  targetMessageId,
  onChanged,
  onBack,
  onSelectItem,
  onOpenPost,
  isVisitorTyping,
  isOtherAgentTyping,
  createTicketToken,
  openCopilotToken,
  composerRef,
  detailPanelShown = false,
  replyFirst = false,
  markRead = true,
}: {
  /** The open item, discriminated by kind — drives both the data adapter and
   *  the derived `ThreadCapabilities`. */
  item: InboxItemRef
  /** Deep-link target: scroll to + flash this message once it's loaded.
   *  Conversation-only (`capabilities.deepLinkJump`). */
  targetMessageId: ConversationMessageId | null
  onChanged: () => void
  /** Mobile-only: return to the list (single-column layout). */
  onBack: () => void
  /** Navigate to another item — a previous conversation from the detail
   *  panel's contact card, or a linked ticket/conversation row. A bare
   *  TypeID, either kind (the route's `setSelectedId` resolves it). */
  onSelectItem: (id: string) => void
  /** Open an embedded post in the host's in-place `?post=` modal (the route owns
   *  the search-param navigation so the agent never leaves the thread). */
  onOpenPost: (postId: string) => void
  isVisitorTyping: boolean
  isOtherAgentTyping: boolean
  /** Bumped by the route's command-bar `create_ticket` action while this
   *  conversation is the active item (unified inbox §M5) — a change opens
   *  this thread's own create-ticket dialog (which needs the conversation
   *  data only this component has loaded). Ignored for a ticket item. */
  createTicketToken?: number
  /** Programmatic "open the Copilot tab" signal — forwarded UNTOUCHED to the
   *  detail panel, which switches to its Copilot tab and focuses the ask input
   *  when the value changes (and reads 0 as "no pending bump", the route's own
   *  reset sentinel). Both item kinds. */
  openCopilotToken?: number
  /** Publishes the composer seam the host's keyboard shortcuts and command
   *  palette drive. Both item kinds. */
  composerRef?: RefObject<ThreadComposerHandle | null>
  /** Whether the viewport shows the detail panel (the host's read of
   *  DETAIL_PANEL_MEDIA_QUERY; false in a server render). Where it shows,
   *  the header's copies of the panel's triage controls, hidden there by CSS,
   *  are not rendered, and the panel loads its own reads. */
  detailPanelShown?: boolean
  /** A first reply is the point (the Try Messenger sheet): the send button
   *  carries a label and the primary fill, and Close steps back to outline. */
  replyFirst?: boolean
  /** Whether the thread is in view, so arriving messages are read. A host
   *  that keeps it mounted but hidden (a tab on a narrow screen) passes false
   *  until it shows it, and the thread is read then. */
  markRead?: boolean
}) {
  const intl = useOptionalIntl()
  const queryClient = useQueryClient()
  const isTicket = item.kind === 'ticket'
  const conversationId = item.kind === 'conversation' ? item.id : null
  const ticketId = item.kind === 'ticket' ? item.id : null
  // Stable per item: the cache writers below close over these keys, and a key
  // rebuilt on every render would rebuild them too, handing fresh callbacks to
  // the memoized detail panel and message bubbles on every render.
  const threadKey = useMemo(
    () => conversationKeys.agentThread(conversationId ?? INACTIVE_CONVERSATION_ID),
    [conversationId]
  )
  const ticketThreadKey = useMemo(
    () => ticketKeys.thread(ticketId ?? INACTIVE_TICKET_ID),
    [ticketId]
  )
  // Each route-context read selects the one value the thread uses, so a router
  // update that leaves them alone does not re-render the whole thread. The
  // current agent's display name attributes optimistic reactions.
  const myName =
    useRouteContext({
      from: '__root__',
      select: (context) => context.session?.user?.name ?? null,
    }) ??
    intl.formatMessage({ id: 'admin.inbox.agentConversationThread.you', defaultMessage: 'You' })
  const myPrincipalId = usePrincipalId()
  const showTickets = useFeatureFlag('supportTickets')
  const supportInbox = useFeatureFlag('supportInbox')
  // B24: the linked-ticket affordances (the header's ticket-status pill, the
  // linked-ticket detail fetch) gate on the resolved ticket permissions, not
  // just the feature flag. `ticket.view` decides whether the ticket is fetched
  // at all (getTicketFn 403s without it, so the query is disabled rather than
  // left to error); `ticket.set_status` decides whether the pill is the
  // interactive dropdown or an inert read-only chip (the mutation 403s without
  // it). Render-only gating — the server fns enforce both regardless.
  const permissions = usePermissions()
  const canViewTickets = permissions.has(PERMISSIONS.TICKET_VIEW)
  const canSetTicketStatus = permissions.has(PERMISSIONS.TICKET_SET_STATUS)
  const [detailsSheetOpen, setDetailsSheetOpen] = useState(false)
  const openDetailsSheet = useCallback(() => setDetailsSheetOpen(true), [])
  const selectFromSheet = useCallback(
    (id: Parameters<typeof onSelectItem>[0]) => {
      setDetailsSheetOpen(false)
      onSelectItem(id)
    },
    [onSelectItem]
  )

  // Reply and Note each hold an independent draft (the rich doc persisted as
  // contentJson + its markdown mirror), so toggling modes preserves each mode's
  // in-progress text/images. Both render the SAME unified RichTextEditor — reply
  // gets mentions on (agent surface), note is the team-internal preset. The
  // per-mode remount key force-remounts the active editor to clear it after a
  // send (an empty controlled value leaves a stale `<p></p>` that traps the
  // cursor) and to re-seed + focus after a text insert.
  const [noteMode, setNoteMode] = useState(false)
  // A note belongs to its ticket alone unless the author says otherwise: this
  // is the per-note ask that also carries it onto the conversations the ticket
  // was opened from. Off for every fresh note (reset after each send, below) —
  // a back-office thread is mostly working chatter, and sharing is a decision
  // about one note rather than a mode the composer stays in.
  const [shareNoteWithConversation, setShareNoteWithConversation] = useState(false)
  // The drafts live outside React state: the editor writes one on every
  // keystroke, which must not re-render this whole thread. What the thread
  // draws from a draft (the send button, AI actions, link previews) subscribes
  // to just that value; everything else reads the latest draft when it acts.
  const [drafts] = useState(createComposerDrafts)
  const [replyKey, setReplyKey] = useState(0)
  const [noteKey, setNoteKey] = useState(0)

  // The one controlled convert dialog's seed, built at whichever entry point
  // opened it: a per-message "Track as feedback" pick, an AI "Track as post"
  // suggestion accepted from a note chip (carries a board), or the
  // conversation-level button in the detail panel. Null = dialog closed.
  // Convert-to-post is conversation-only (§2.5/§2.7 — deferred for tickets).
  const [convertSeed, setConvertSeed] = useState<{
    title: string
    content: string
    boardId?: string
  } | null>(null)
  // The message driving the share-post picker (conversation-only).
  const [shareMsg, setShareMsg] = useState<AgentConversationMessageDTO | null>(null)
  // The end-conversation reason dialog (conversation-only).
  const [endDialogOpen, setEndDialogOpen] = useState(false)
  // The add-customer (group thread) dialog (conversation-only).
  const [addParticipantOpen, setAddParticipantOpen] = useState(false)

  // "Jump to message" deep-link state (conversation-only). pendingTarget is the
  // message we still need to scroll to (null once resolved); highlightId is the
  // one currently flashing. pendingTargetRef mirrors pendingTarget so the
  // auto-scroll-to-bottom effect can read it without listing it as a dep (which
  // would re-fire a bottom-scroll the instant the jump resolves).
  const [pendingTarget, setPendingTarget] = useState<ConversationMessageId | null>(targetMessageId)
  const [highlightId, setHighlightId] = useState<ConversationMessageId | null>(null)
  const pendingTargetRef = useRef<ConversationMessageId | null>(targetMessageId)
  pendingTargetRef.current = pendingTarget
  const jumpPagesRef = useRef(0)

  const sendTyping = useTypingSender(isTicket ? null : conversationId)
  const { onLocalInput } = useConversationTyping(sendTyping)

  const { upload } = useAgentFileUpload()
  const {
    items: attachmentItems,
    attachments: pendingAttachments,
    addFiles,
    remove: removeAttachment,
    retry: retryAttachment,
    clear: clearAttachments,
    uploading,
  } = useConversationComposerAttachments(upload)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Both kind's thread queries are always called (rules of hooks) but only one
  // is ever `enabled` — the conversation adapter is unchanged from before the
  // fold (same key/query the route loader's SSR prefetch warms); the ticket
  // adapter reads the sibling factory in queries/inbox.ts.
  const {
    data: convThread,
    isLoading: convLoading,
    error: convError,
  } = useQuery({
    ...conversationInboxQueries.thread(conversationId ?? INACTIVE_CONVERSATION_ID),
    enabled: !isTicket,
  })
  const { data: ticketThread, isLoading: ticketThreadLoading } = useQuery({
    ...inboxQueries.ticketThread(ticketId ?? INACTIVE_TICKET_ID),
    enabled: isTicket,
  })
  const { data: ticket, isLoading: ticketDetailLoading } = useQuery({
    ...inboxQueries.ticketDetail(ticketId ?? INACTIVE_TICKET_ID),
    enabled: isTicket,
  })

  // Whether this ticket was opened from any conversation. The composer's
  // share-this-note control exists only when there is somewhere to share to;
  // a standalone internal task, and the customer pair (one thread already, so
  // the service refuses to carry across it), both leave it off the composer
  // entirely rather than offering a choice that does nothing.
  const { data: provenanceConversations } = useQuery({
    ...ticketQueries.provenanceConversations(ticketId ?? INACTIVE_TICKET_ID),
    enabled: isTicket && !!ticketId && ticket?.type !== 'customer',
  })
  const canShareNote = (provenanceConversations?.count ?? 0) > 0

  // The linked customer ticket (unified inbox §2.1's one-row rule): a plain
  // conversation may wear a ticket chip/status pill even though it renders
  // its own row. Resolved in two hops — the summary tells us the id, then
  // the full DTO (same cache key as a ticket item's own `ticket` query above)
  // drives the header's ticket-status pill + the panel's Ticket card/Links.
  // The thread request loads the link with the thread and seeds it, so it
  // waits for the thread rather than racing it with a request of its own.
  const { data: linkedTicketSummary } = useQuery({
    ...inboxQueries.conversationTicketLink(conversationId ?? INACTIVE_CONVERSATION_ID),
    enabled: !isTicket && !!conversationId && !!convThread,
  })
  // A pair the viewer cannot open reads as `{ hidden: true }`: there is a
  // ticket, so no Create ticket is offered, and nothing about it is shown.
  const pairHidden = isHiddenTicketLink(linkedTicketSummary)
  const linkedTicketId =
    linkedTicketSummary && !isHiddenTicketLink(linkedTicketSummary) ? linkedTicketSummary.id : null
  const { data: linkedTicketFull } = useQuery({
    ...inboxQueries.ticketDetail(linkedTicketId ?? INACTIVE_TICKET_ID),
    // No `ticket.view` → the detail fn can only 403 (B24): skip the fetch and
    // let the header/panel render no ticket affordance at all.
    enabled: !!linkedTicketId && canViewTickets,
  })
  // The ticket in scope for both the header pill and the detail panel: the
  // item's own ticket (a ticket item), or the conversation's linked one.
  const panelTicket: TicketDTO | null | undefined = isTicket ? ticket : linkedTicketFull

  // The ticket status catalogue, needed to resolve "Resolve" -> the default
  // closed-category status (§3.4), and the close-confirm's "Resolve ticket
  // and close" -> the 'resolved' closed status. Shared cache key with the
  // route's own read, so mounting both costs one request, not two. The
  // statuses fn reads on `ticket.view`, so a linked ticket the agent can't
  // view (B24) keeps it disabled.
  const { data: ticketStatusList } = useQuery({
    ...ticketQueries.statuses(),
    enabled: isTicket || (!!linkedTicketId && canViewTickets),
  })

  const conversation = convThread?.conversation
  const messages: AgentConversationMessageDTO[] = isTicket
    ? (ticketThread?.messages ?? [])
    : (convThread?.messages ?? [])
  const gallery = useGalleryValue(messages, { includeInternal: true })
  // Read at click time by the stable Improve answer handler.
  const threadMessagesRef = useRef(messages)
  threadMessagesRef.current = messages
  const issuePeople = useMemo(
    () =>
      conversation?.channel === 'github' ? githubIssuePeopleFromMessages(messages) : undefined,
    [conversation?.channel, messages]
  )
  const hasMoreOlder = isTicket ? (ticketThread?.hasMore ?? false) : (convThread?.hasMore ?? false)
  const isLoading = isTicket ? ticketThreadLoading || ticketDetailLoading : convLoading

  // CONVERGENCE PHASE 2 provenance: this thread is a PAIR view when its rows
  // come from both parents — a conversation view with `includeLinkedTicket`,
  // or a ticket view whose pair-thread union includes conversation-parented
  // rows. Legacy ticket-parented rows then carry the muted "via ticket
  // thread" marker (AgentMessageBubble's ticketProvenance). Derived from the
  // loaded rows rather than the link state so a standalone/back-office thread
  // (every row ticket-parented) never shows it.
  const isPairThread = messages.some((m) => m.conversationId != null)

  // Derived once the ticket's type is known; a plain-object default while it's
  // still loading (never rendered — the isLoading guard below returns first).
  // A tracker has no requester, so it has no plain reply. A teammate who may
  // reply to tickets gets Reply all instead: the reply goes to every customer
  // ticket the tracker tracks. Note stays the default.
  const isTracker = isTicket && ticket?.type === 'tracker'
  const trackerReplyAll = isTracker && permissions.has(PERMISSIONS.TICKET_REPLY)
  const capabilities: ThreadCapabilities = isTicket
    ? {
        ...ticketCapabilities(ticket?.type ?? 'customer'),
        ...(trackerReplyAll ? { reply: true } : {}),
      }
    : CONVERSATION_CAPABILITIES
  const replyAllMode = trackerReplyAll && !noteMode

  // back_office/tracker tickets are note-only (§2.5) — force the mode once the
  // ticket's type resolves (it may not be known yet on first render). A
  // tracker also opens on Note where Reply all is offered.
  useEffect(() => {
    if (!capabilities.reply || isTracker) setNoteMode(true)
  }, [capabilities.reply, isTracker, ticketId])

  // Every switch of the composer mode (the menu, the shortcuts, the copilot
  // insert). A tracker's Reply all carries text only, so files already staged
  // keep the composer in Note until they are removed, and the teammate is told
  // why.
  // Returns whether it switched, so a caller holding text for the reply
  // composer (the copilot insert) can drop it instead of landing it later.
  const switchNoteMode = useStableCallback((note: boolean): boolean => {
    if (!note && trackerReplyAll && attachmentItems.length > 0) {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.replyAllRemoveFiles',
          defaultMessage: "Reply all can't include files. Remove them to switch.",
        })
      )
      return false
    }
    setNoteMode(note)
    return true
  })

  // Every way into the attachment tray (paperclip, paste, drop). A tracker's
  // Reply all carries text only, so it stages nothing and says why.
  const stageFiles = useStableCallback((files: File[] | FileList) => {
    if (replyAllMode) {
      toast.error(intl.formatMessage(REPLY_ALL_NO_FILES))
      return
    }
    void addFiles(files)
  })
  // Same as the visitor messenger: paste/drop stages the tray. The editor has
  // no onImageUpload, so it never inlines a resizableImage into the draft.
  // Paste still works for an image from the clipboard; drop/paste now accept
  // any file, same as the paperclip picker.
  const handleComposerPaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      stageFiles(files)
    },
    [stageFiles]
  )
  const handleComposerDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      stageFiles(files)
    },
    [stageFiles]
  )
  // How many tickets a Reply all reaches, and how many of them are hidden.
  const { data: trackerLinks } = useQuery({
    ...ticketQueries.links(ticketId ?? INACTIVE_TICKET_ID),
    enabled: trackerReplyAll,
  })
  const trackerHiddenCount = trackerLinks?.hiddenCount ?? 0
  const trackerLinkedCount = (trackerLinks?.linked.length ?? 0) + trackerHiddenCount

  const linkPreviewsEnabled = capabilities.linkPreviews && supportInbox

  // The unread divider sits immediately above the first message newer than the
  // agent's read watermark — i.e. the first message that "mark unread" or new
  // arrivals resurfaced. Conversation-only for now: a ticket's assignee
  // watermark isn't exposed on `TicketDTO` yet, and `deepLinkJump`/an in-thread
  // "New" divider aren't part of the ticket capability matrix this milestone —
  // ticket unread is surfaced at the list level (`inboxQueries.itemList`'s
  // per-row badge) instead.
  const agentLastReadAt = conversation?.agentLastReadAt
  const firstUnreadId = useMemo(() => {
    if (isTicket || !agentLastReadAt) return null
    const readMs = new Date(agentLastReadAt).getTime()
    const first = messages.find(
      (m) => m.senderType !== 'system' && new Date(m.createdAt).getTime() > readMs
    )
    return first?.id ?? null
  }, [isTicket, messages, agentLastReadAt])

  // Older-page backfill: the conversation path is the existing shared hook,
  // parameterized to a no-op (`conversationId: null`) when a ticket is open;
  // the ticket path is a small local mirror of it (listTicketMessagesFn's
  // before-cursor + prependOlderTicketMessages), parameterized the same way.
  const { loadingOlder: convLoadingOlder, loadOlder: loadOlderConversation } = useOlderMessages({
    conversationId: isTicket ? null : conversationId,
    messages,
    onPage: (page) =>
      queryClient.setQueryData(threadKey, (prev: AgentThreadCache | undefined) =>
        prependOlderAgentMessages(prev, page)
      ),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToLoadOlder',
          defaultMessage: 'Failed to load older messages',
        })
      ),
  })
  const [ticketLoadingOlder, setTicketLoadingOlder] = useState(false)
  const loadOlderTicket = useCallback(async () => {
    if (!ticketId || ticketLoadingOlder || messages.length === 0) return
    setTicketLoadingOlder(true)
    try {
      const page = await listTicketMessagesFn({ data: { ticketId, before: messages[0].id } })
      queryClient.setQueryData(ticketThreadKey, (prev: TicketThreadCache | undefined) =>
        prependOlderTicketMessages(prev, page)
      )
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToLoadOlder',
          defaultMessage: 'Failed to load older messages',
        })
      )
    } finally {
      setTicketLoadingOlder(false)
    }
  }, [ticketId, ticketLoadingOlder, messages, queryClient, ticketThreadKey, intl])
  const loadingOlder = isTicket ? ticketLoadingOlder : convLoadingOlder
  const loadOlder = isTicket ? loadOlderTicket : loadOlderConversation

  // Default the convert/draft dialog to the conversation subject + the last thing the visitor said.
  const lastVisitorMessage = messages.findLast((m) => m.senderType === 'visitor')
  const convertDefaultTitle = conversation?.subject ?? ''
  const convertDefaultContent = lastVisitorMessage?.content ?? ''
  // Conversation-level "Track as feedback" seeds from the FIRST visitor message
  // (the original ask) rather than the latest one — that's the request worth
  // capturing as a post. Title falls back to a preview of it when there's no
  // subject.
  const firstVisitorMessage = messages.find((m) => m.senderType === 'visitor')
  const trackConvoTitle =
    conversation?.subject ?? firstVisitorMessage?.content.trim().slice(0, 200) ?? ''
  const trackConvoContent = firstVisitorMessage?.content ?? ''
  // Stable handlers for the (now `memo`'d) InboxDetailPanel — an inline arrow
  // here would be a fresh prop every render and defeat the memo outright.
  // trackConvoTitle/trackConvoContent only change when the conversation/first
  // visitor message actually does, so this rarely recreates in practice.
  const handleTrackAsFeedback = useCallback(
    () => setConvertSeed({ title: trackConvoTitle, content: trackConvoContent }),
    [trackConvoTitle, trackConvoContent]
  )
  const handleCreateTicketFromPanel = useCallback(() => setCreateTicketOpen(true), [])

  // The conversation DTO carries no principal type, so treat "no captured
  // contact email on file" as the anonymous-visitor signal — exactly when the
  // convert dialog should offer the optional email-capture field.
  const visitorContactEmail = conversation?.visitorEmail ?? null
  const visitorIsAnonymous = conversation != null && visitorContactEmail == null

  // Whether the open conversation is already closed — hides the overflow's
  // "End conversation" item once it no longer applies.
  const isClosedConversation = !isTicket && conversation?.status === 'closed'

  // Create-ticket dialog defaults (unified inbox §M5): title from the subject
  // or first message (mirrors "Track as feedback"'s own default), requester
  // fixed to this conversation's visitor.
  const requesterPrincipalId = conversation?.visitor.principalId
  const requesterName = conversation?.visitor.displayName
  const requesterImage = conversation?.visitor.avatarUrl
  const createTicketDefaultRequester = useMemo(
    () =>
      requesterPrincipalId !== undefined
        ? {
            principalId: requesterPrincipalId,
            name: requesterName ?? '',
            email: visitorContactEmail,
            image: requesterImage ?? null,
          }
        : null,
    [requesterPrincipalId, requesterName, requesterImage, visitorContactEmail]
  )

  // The agent's latest message is "Seen" once the visitor read watermark
  // reaches it. Conversation-only (a ticket carries no visitor read watermark
  // on its DTO yet) — `conversation` is undefined for a ticket, so this is
  // naturally false there.
  const lastAgentMessage = messages.findLast((m) => m.senderType === 'agent')
  const lastAgentSeen =
    !!conversation?.visitorLastReadAt &&
    !!lastAgentMessage &&
    new Date(conversation.visitorLastReadAt).getTime() >=
      new Date(lastAgentMessage.createdAt).getTime()

  // Phase C conversational block layer, agent side (CF3): the same pure
  // derivation the customer-facing widget renders from (conversation-rows.ts),
  // computed ONCE per [messages, conversation.status] and threaded into rows
  // so AgentMessageBubble's read-only block summary can tell an answered
  // block from a still-pending one instead of always rendering the "live"
  // look. A ticket carries no block messages, so this is a harmless no-op map
  // for that path.
  const blockStates = useMemo(
    () => computeBlockStates(messages, conversation?.status === 'closed'),
    [messages, conversation?.status]
  )

  // Flatten the thread into virtualized rows (load-older → messages w/ unread
  // divider → empty → seen → typing). anchorTo:'end' + followOnAppend keep the
  // view pinned to the newest message and stick to the bottom as messages stream
  // in; getItemKey (message id) lets the virtualizer hold the viewport when older
  // history is prepended, and measureElement re-pins after late-loading images
  // grow a row (replacing the old one-shot scroll + ResizeObserver pinning).
  const rows = useMemo(
    () =>
      buildAdminConversationRows({
        messages,
        hasMoreOlder,
        firstUnreadId,
        showSeen: lastAgentSeen && !isVisitorTyping,
        showTyping: capabilities.typing && isVisitorTyping,
        blockStates,
      }),
    [
      messages,
      hasMoreOlder,
      firstUnreadId,
      lastAgentSeen,
      isVisitorTyping,
      capabilities.typing,
      blockStates,
    ]
  )

  // The message list owns the virtualizer (see ThreadMessages); the thread
  // scrolls it through this handle. A pending `?m=` jump owns the initial
  // scroll, so the list consumes its one-shot without scrolling to the bottom.
  const messagesRef = useRef<ThreadMessagesHandle | null>(null)
  const skipInitialScroll = useCallback(() => pendingTargetRef.current != null, [])

  // After our own send, jump to the freshly-appended message — followOnAppend
  // only auto-follows when already at the bottom, so an agent who replied while
  // scrolled up still lands on their message. Deferred to a layout effect so the
  // new row exists in `rows` before we scroll (onSuccess appends it this tick,
  // when rows.length is still stale).
  const pendingOwnSendScroll = useRef(false)
  useLayoutEffect(() => {
    if (!pendingOwnSendScroll.current || rows.length === 0) return
    pendingOwnSendScroll.current = false
    messagesRef.current?.scrollToIndex(rows.length - 1, { align: 'end' })
  }, [rows.length])

  const lastMessageId = messages.at(-1)?.id

  // Re-arm the jump whenever the URL target changes (e.g. clicking another
  // "Saved for later" message while this conversation is already open).
  // Conversation-only — a ticket selection never carries a `?m=`.
  useEffect(() => {
    setPendingTarget(targetMessageId)
    jumpPagesRef.current = 0
  }, [targetMessageId])

  // Resolve a pending jump: once the target message is loaded, center it via the
  // virtualizer and flash it (scrollToIndex self-corrects as off-screen rows are
  // measured); otherwise pull older pages (capped) until it appears or we run
  // out. Giving up clears pendingTarget so normal scrolling resumes.
  useEffect(() => {
    if (!capabilities.deepLinkJump || !pendingTarget || isLoading) return
    const index = rows.findIndex((r) => r.type === 'message' && r.message.id === pendingTarget)
    if (index >= 0) {
      messagesRef.current?.scrollToIndex(index, { align: 'center' })
      setHighlightId(pendingTarget)
      setPendingTarget(null)
      return
    }
    if (hasMoreOlder && !loadingOlder && jumpPagesRef.current < MAX_JUMP_PAGES) {
      jumpPagesRef.current += 1
      void loadOlder()
    } else if (!hasMoreOlder || jumpPagesRef.current >= MAX_JUMP_PAGES) {
      setPendingTarget(null)
    }
  }, [
    capabilities.deepLinkJump,
    pendingTarget,
    rows,
    isLoading,
    hasMoreOlder,
    loadingOlder,
    loadOlder,
  ])

  // Clear the flash once it has played through.
  useEffect(() => {
    if (!highlightId) return
    const t = setTimeout(() => setHighlightId(null), FLASH_MS)
    return () => clearTimeout(t)
  }, [highlightId])

  // Clear the agent-side unread badge when a thread is open and new visitor
  // messages arrive — opening + reading should mark read, not only replying.
  // Conversation adapter: the existing shared hook, no-op'd (`conversationId:
  // null`) while a ticket is open. A thread already read through its newest
  // message writes nothing. A read moves only the row's unread badge, so the
  // cached lists are patched in place rather than refetched with the counts.
  const onConversationRead = useCallback(() => {
    if (conversationId) applyConversationReadToLists(queryClient, conversationId)
  }, [queryClient, conversationId])
  useMarkReadOnIncoming({
    conversationId: isTicket ? null : conversationId,
    messages,
    whenLastFrom: 'visitor',
    enabled: !isLoading && markRead,
    readThrough: conversation?.agentLastReadAt ?? null,
    onMarked: onConversationRead,
  })
  // Ticket adapter: mark read once the thread has loaded, and again whenever a
  // new message lands while it's open — simpler than the conversation side's
  // sender-side gating (an agent's own reply re-marking read is a harmless
  // no-op here, and a ticket carries no per-message read nuance yet).
  useEffect(() => {
    if (!ticketId || isLoading) return
    void markTicketReadFn({ data: { ticketId } })
      .then(() => onChanged())
      .catch(() => {})
    // lastMessageId (declared above) re-fires this on every new arrival.
  }, [ticketId, isLoading, lastMessageId, onChanged])

  // Apply `update`/removal to the message with `messageId` in whichever thread
  // cache is active. Reactions/flags/delete all resolve their target purely
  // from `messageId` server-side (the fns take no conversationId/ticketId), so
  // one message-level action can target either cache uniformly — only the
  // cache WRITE needs to know which kind is open.
  const patchActiveMessage = useCallback(
    (
      messageId: ConversationMessageId,
      update: (m: AgentConversationMessageDTO) => AgentConversationMessageDTO
    ) => {
      if (isTicket) {
        queryClient.setQueryData(ticketThreadKey, (prev: TicketThreadCache | undefined) =>
          updateTicketThreadMessage(prev, messageId, update)
        )
      } else {
        queryClient.setQueryData(threadKey, (prev: AgentThreadCache | undefined) =>
          updateAgentThreadMessage(prev, messageId, update)
        )
      }
    },
    [isTicket, queryClient, ticketThreadKey, threadKey]
  )
  const removeActiveMessage = useCallback(
    (messageId: ConversationMessageId) => {
      if (isTicket) {
        queryClient.setQueryData(ticketThreadKey, (prev: TicketThreadCache | undefined) =>
          removeTicketThreadMessage(prev, messageId)
        )
      } else {
        queryClient.setQueryData(threadKey, (prev: AgentThreadCache | undefined) =>
          removeAgentThreadMessage(prev, messageId)
        )
      }
    },
    [isTicket, queryClient, ticketThreadKey, threadKey]
  )
  const invalidateActiveThread = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: isTicket ? ticketThreadKey : threadKey })
  }, [isTicket, queryClient, ticketThreadKey, threadKey])

  // Merge a freshly-sent message into the open thread's cache (dedup by id).
  // `res.conversation` is only present on the conversation path's response.
  //
  // `notifyChanged` defaults to true (the note-add path relies on it — notes
  // never echo back over SSE, so `onChanged` → `refreshInbox` is the only
  // reconciliation for them). The reply path (`sendMutation`, below) passes
  // `false`: replying already writes straight into this cache above, AND the
  // reply's SSE echo (its `conversation` event) fires `agentEventChangesInboxList` →
  // `refreshInboxList` (see inbox.tsx's stream handler) — so calling
  // `onChanged` here too was a redundant second broad invalidation racing the
  // SSE one (QC-3).
  const appendToThread = (
    res: {
      conversation?: ConversationDTO
      message: ConversationMessageDTO
    },
    notifyChanged = true
  ) => {
    if (isTicket) {
      queryClient.setQueryData(ticketThreadKey, (prev: TicketThreadCache | undefined) =>
        appendSentTicketMessage(prev, { message: res.message })
      )
    } else {
      queryClient.setQueryData(threadKey, (prev: AgentThreadCache | undefined) =>
        appendSentAgentMessage(prev, {
          conversation: res.conversation as ConversationDTO,
          message: res.message,
        })
      )
    }
    if (notifyChanged) onChanged()
  }

  // The id of the reply being sent, kept until a send is confirmed. A send
  // that fails puts the draft back, and sending it again repeats the id, so a
  // reply the server did store is not stored, or emailed, a second time.
  const replyAttemptId = useRef<string | undefined>(undefined)

  const sendMutation = useMutation({
    // Keyed by conversation so the inbox can hold this send's own echo until
    // the response lands (thread-echo.ts). A ticket send has no key.
    mutationKey: isTicket
      ? undefined
      : conversationKeys.agentSend(conversationId ?? INACTIVE_CONVERSATION_ID),
    mutationFn: (vars: {
      content: string
      contentJson: JSONContent | null
      attachments?: ConversationAttachment[]
      // P2-D.1: the explicit "Send untranslated" fallback offered after a
      // TRANSLATION_FAILED error — bypasses translation for this one send.
      // Conversation-only; the ticket send path never throws these errors.
      skipTranslation?: boolean
      // This send's id, the same on a retry (see replyAttemptId).
      attemptId?: string
      // PP-6: restores the composer to the exact draft snapshotted at send time.
      // The composer clears optimistically on mutate; on any failure this puts
      // the typed reply back so a failed send never loses the draft. Not sent to
      // the server — consumed purely by onError.
      restoreDraft?: () => void
    }) =>
      isTicket
        ? sendTicketMessageFn({
            data: {
              ticketId: ticketId ?? INACTIVE_TICKET_ID,
              content: vars.content,
              contentJson: vars.contentJson,
              attachments: vars.attachments,
              // A tracker's only reply is Reply all.
              ...(isTracker ? { replyAll: true } : {}),
              attemptId: vars.attemptId,
            },
          })
        : sendAgentMessageFn({
            data: {
              conversationId: conversationId ?? INACTIVE_CONVERSATION_ID,
              content: vars.content,
              contentJson: vars.contentJson,
              attachments: vars.attachments,
              skipTranslation: vars.skipTranslation,
              attemptId: vars.attemptId,
            },
          }),
    onSuccess: (res, vars) => {
      // Confirmed: the next reply is a new one, even with the same words.
      if (replyAttemptId.current === vars.attemptId) replyAttemptId.current = undefined
      clearAttachments()
      // Our own send always lands at the bottom (followOnAppend only follows
      // when already at end); the layout effect scrolls once the row exists.
      pendingOwnSendScroll.current = true
      // notifyChanged: false — the SSE echo of this send is the single
      // reconciliation path for the inbox list (see appendToThread's doc
      // comment); calling onChanged here too raced it with a redundant
      // broad invalidation.
      appendToThread(res, false)
      // Belt-and-braces: sending via the Send button momentarily moves focus
      // there, so hand it back — but only if the user hasn't since moved on
      // (e.g. clicked a triage control mid-flight); never yank focus back.
      if (isSendControlFocused()) activeEditorRef.current?.focus('end')
    },
    onError: (error, vars) => {
      // Restore the composer to the exact draft cleared at send time so a failed
      // send never loses the typed reply — regardless of which branch below
      // handles the error. The translation-fallback toasts re-send `vars` (which
      // still carries the content), so a subsequent retry re-clears optimistically.
      vars.restoreDraft?.()
      // The reply carried an inline image/embed that a translated send cannot
      // preserve — BLOCKED before the model ever ran (see
      // resolveOutgoingReplyTranslation), never silently dropped. Same choice
      // UX as the unavailable-translation case below.
      if (error instanceof Error && isTranslationRichContentMessage(error.message)) {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.couldNotTranslateYour',
            defaultMessage: 'Could not translate your reply.',
          }),
          {
            description: intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.translationRichContent',
              defaultMessage:
                'Translation cannot carry images or embeds. Send untranslated to keep them, or remove them and try again.',
            }),
            action: {
              label: intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.sendUntranslated',
                defaultMessage: 'Send untranslated',
              }),
              onClick: () => {
                // Re-clear the composer we restored above, then resend.
                drafts.set('reply', EMPTY_DRAFT)
                setReplyKey((k) => k + 1)
                sendMutation.mutate({ ...vars, skipTranslation: true })
                requestAnimationFrame(() => activeEditorRef.current?.focus('end'))
              },
            },
          }
        )
        return
      }
      // Translation failed and the send was BLOCKED (never sent untranslated
      // silently) — offer the explicit fallback rather than a generic toast.
      if (error instanceof Error && isTranslationUnavailableMessage(error.message)) {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.couldNotTranslateYour',
            defaultMessage: 'Could not translate your reply.',
          }),
          {
            description: intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.translationUnavailable',
              defaultMessage: 'Send it in your own language instead, or try again.',
            }),
            action: {
              label: intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.sendUntranslated',
                defaultMessage: 'Send untranslated',
              }),
              onClick: () => {
                // Re-clear the composer we restored above, then resend.
                drafts.set('reply', EMPTY_DRAFT)
                setReplyKey((k) => k + 1)
                sendMutation.mutate({ ...vars, skipTranslation: true })
                requestAnimationFrame(() => activeEditorRef.current?.focus('end'))
              },
            },
          }
        )
        return
      }
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToSendMessage',
          defaultMessage: 'Failed to send message',
        })
      )
    },
  })

  const noteMutation = useMutation({
    mutationFn: (vars: {
      content: string
      contentJson: JSONContent | null
      attachments?: ConversationAttachment[]
      // PP-6: restores the composer draft on failure (see sendMutation).
      restoreDraft?: () => void
    }) =>
      isTicket
        ? addTicketNoteFn({
            data: {
              ticketId: ticketId ?? INACTIVE_TICKET_ID,
              content: vars.content,
              contentJson: vars.contentJson,
              attachments: vars.attachments,
              // Only ever true when the control was offered AND pressed; the
              // server treats an absent ask as ticket-only regardless.
              shareWithConversation: canShareNote && shareNoteWithConversation,
            },
          })
        : addConversationNoteFn({
            data: {
              conversationId: conversationId ?? INACTIVE_CONVERSATION_ID,
              content: vars.content,
              contentJson: vars.contentJson,
              attachments: vars.attachments,
            },
          }),
    onSuccess: (res) => {
      clearAttachments()
      // Sharing is decided per note, so the next one starts private again.
      setShareNoteWithConversation(false)
      pendingOwnSendScroll.current = true
      appendToThread(res)
      // See sendMutation.onSuccess — same Send-button focus cover.
      if (isSendControlFocused()) activeEditorRef.current?.focus('end')
    },
    onError: (_error, vars) => {
      vars.restoreDraft?.()
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToAddNote',
          defaultMessage: 'Failed to add note',
        })
      )
    },
  })

  // Re-fetch the thread (priority/assignee/tags live on the conversation row)
  // and the inbox after a metadata mutation handled by a child CONVERSATION
  // control. Conversation-only — the ticket header's controls call `onChanged`
  // (the route's own refresh) directly, mirroring the pre-fold TicketDetail:
  // their mutations already seed `ticketKeys.detail`/`ticketKeys.list` caches
  // themselves (lib/client/mutations/inbox.ts), so there's nothing extra to
  // invalidate here for a ticket.
  const refreshThread = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: threadKey })
    // The detail panel's "Previous conversations" list has its own cache key —
    // keep it fresh after a status/assignment/label change.
    void queryClient.invalidateQueries({ queryKey: conversationKeys.agentUserConversations() })
    onChanged()
  }, [queryClient, threadKey, onChanged])

  // P2-D.1 inbox translation: activation banner/toggle + per-message
  // translation display, gated on the inboxTranslation capability. A no-op
  // hook (everything false/undefined) when the capability is off, so a
  // ticket's behavior is unaffected. It starts once the conversation has
  // loaded: the thread request brings the agent's language preference with it.
  const inboxTranslationEnabled = capabilities.inboxTranslation
  const inboxTranslation = useInboxTranslation({
    enabledFlag: inboxTranslationEnabled && !!conversation,
    conversationId: conversationId ?? INACTIVE_CONVERSATION_ID,
    translationState: conversation?.translation,
    messages,
    onChanged: refreshThread,
  })

  const deleteMutation = useMutation({
    mutationFn: (messageId: ConversationMessageId) =>
      deleteConversationMessageFn({ data: { messageId } }),
    onSuccess: (_r, messageId) => removeActiveMessage(messageId),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToDeleteMessage',
          defaultMessage: 'Failed to delete message',
        })
      ),
  })

  // Add files to / remove a file from a sent message (same author rule as Edit).
  const handleFileChange = useCallback(
    (message: AgentConversationMessageDTO) => {
      patchActiveMessage(message.id, () => message)
      onChanged()
    },
    [onChanged, patchActiveMessage]
  )
  const { addFiles: handleAddFiles, removeFile: handleRemoveFile } = useMessageFileChanges({
    upload,
    onUpdated: handleFileChange,
  })

  const handleEditMessage = useCallback(
    async (
      messageId: ConversationMessageId,
      draft: { content: string; contentJson: AgentConversationMessageDTO['contentJson'] }
    ) => {
      try {
        const message = await editConversationMessageFn({
          data: { messageId, content: draft.content, contentJson: draft.contentJson },
        })
        patchActiveMessage(message.id, () => message)
        onChanged()
      } catch {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.failedToEditMessage',
            defaultMessage: 'Failed to edit message',
          })
        )
        throw new Error('Failed to edit message')
      }
    },
    [onChanged, patchActiveMessage, intl]
  )

  // Toggle the caller's emoji reaction on a message (optimistic; the SSE
  // message_updated reconciles counts across agents on the conversation side —
  // a ticket-parented reaction has no live broadcast yet, see message.actions.ts,
  // so this mutation's own onSuccess is the only reconciliation there). The
  // server fn resolves the message's parent by id, so it's shared verbatim by
  // both kinds.
  const reactionMutation = useMutation({
    mutationFn: (vars: { messageId: ConversationMessageId; emoji: string; hasReacted: boolean }) =>
      (vars.hasReacted ? removeMessageReactionFn : addMessageReactionFn)({
        data: { messageId: vars.messageId, emoji: vars.emoji },
      }),
    onMutate: (vars) =>
      patchActiveMessage(vars.messageId, (m) =>
        toggleReactionLocal(m, vars.emoji, vars.hasReacted, myName)
      ),
    // Reconcile to the server's canonical reaction list (real reactor names +
    // authoritative counts) for just this message — no thread refetch, so loaded
    // history and scroll position are preserved.
    onSuccess: (data, vars) =>
      patchActiveMessage(vars.messageId, (m) => ({ ...m, reactions: data.reactions })),
    onError: () => {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToUpdateReaction',
          defaultMessage: 'Failed to update reaction',
        })
      )
      invalidateActiveThread()
    },
  })

  // Toggle the caller's personal "Saved for later" flag on a message
  // (optimistic; reconciled to the server's flaggedAt; refreshes the saved
  // feed). Shared verbatim by both kinds — see reactionMutation's comment.
  const flagMutation = useMutation({
    mutationFn: (vars: { messageId: ConversationMessageId; flagged: boolean }) =>
      setMessageFlagFn({ data: { messageId: vars.messageId, flagged: vars.flagged } }),
    onMutate: (vars) =>
      patchActiveMessage(vars.messageId, (m) => ({
        ...m,
        flaggedAt: vars.flagged ? (m.flaggedAt ?? new Date().toISOString()) : null,
      })),
    onSuccess: (data, vars) => {
      patchActiveMessage(vars.messageId, (m) => ({ ...m, flaggedAt: data.flaggedAt }))
      // The "Saved for later" feed changed.
      void queryClient.invalidateQueries({ queryKey: conversationKeys.agentFlagged() })
    },
    onError: () => {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToUpdateFlag',
          defaultMessage: 'Failed to update flag',
        })
      )
      invalidateActiveThread()
    },
  })

  // Remove the active SLA (overflow menu); the thread refetch drops the chip
  // and other agents' inboxes update off the broadcast. Conversation-only — a
  // ticket has no SLA chip in this milestone's header.
  const removeSlaMutation = useMutation({
    mutationFn: () =>
      removeConversationSlaFn({
        data: { conversationId: conversationId ?? INACTIVE_CONVERSATION_ID },
      }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.slaRemoved',
          defaultMessage: 'SLA removed',
        })
      )
      refreshThread()
    },
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToRemoveSla',
          defaultMessage: 'Failed to remove SLA',
        })
      ),
  })

  // Mark unread from a message. The conversation and ticket fns each need their
  // own parent id (unlike reactions/flags/delete, which resolve it from the
  // message row) — see markConversationUnreadFromMessageFn/
  // markTicketUnreadFromMessageFn's schemas. onChanged refreshes the inbox
  // badge; the thread stays open (the auto-read effect's deps are stable, so it
  // won't immediately re-mark read).
  const markUnreadMutation = useMutation({
    mutationFn: (messageId: ConversationMessageId) =>
      isTicket
        ? markTicketUnreadFromMessageFn({
            data: { ticketId: ticketId ?? INACTIVE_TICKET_ID, messageId },
          })
        : markConversationUnreadFromMessageFn({
            data: { conversationId: conversationId ?? INACTIVE_CONVERSATION_ID, messageId },
          }),
    onSuccess: () => onChanged(),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToMarkUnread',
          defaultMessage: 'Failed to mark unread',
        })
      ),
  })
  const retryGithubMutation = useMutation({
    mutationFn: async (messageId: ConversationMessageId) => {
      const { retryGitHubAgentMessageFn } = await import('@/integrations/github/server/functions')
      await retryGitHubAgentMessageFn({ data: { messageId } })
    },
    onError: (error) => {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.githubSendFailed',
          defaultMessage: 'Could not send to GitHub.',
        })
      )
    },
  })

  // Stable per-message dispatchers for AgentMessageBubble (perf review): each
  // bubble is `memo`'d, so passing a FRESH closure per message per render
  // (the pre-refactor shape — e.g. `() => deleteMutation.mutate(m.id)` built
  // fresh inside renderRow for every row on every render) would defeat the
  // memo outright, since a new function reference always fails the prop
  // equality check. These read the message id (or the whole message, where
  // the handler needs its content) as an argument instead, so the SAME
  // top-level reference is handed to every row; `mutate`/`mutateAsync` from
  // `useMutation` are themselves stable across renders, so these only need to
  // be recreated if the mutation's `.mutate` identity ever changed (it
  // doesn't in practice).
  const handleToggleReaction = useCallback(
    (messageId: ConversationMessageId, emoji: string, hasReacted: boolean) =>
      reactionMutation.mutate({ messageId, emoji, hasReacted }),
    [reactionMutation.mutate]
  )
  const handleToggleFlag = useCallback(
    (messageId: ConversationMessageId, next: boolean) =>
      flagMutation.mutate({ messageId, flagged: next }),
    [flagMutation.mutate]
  )
  const handleSharePost = useCallback((message: AgentConversationMessageDTO) => {
    setShareMsg(message)
  }, [])
  const handleTrackAsPost = useCallback((message: AgentConversationMessageDTO) => {
    setConvertSeed({ title: message.content.trim().slice(0, 200), content: message.content })
  }, [])
  const handleTrackSuggestion = useCallback((message: AgentConversationMessageDTO) => {
    if (message.postSuggestion) setConvertSeed(message.postSuggestion)
  }, [])
  const [improveSeed, setImproveSeed] = useState<ImproveAnswerSeed | null>(null)
  const handleImproveAnswer = useCallback((message: AgentConversationMessageDTO) => {
    setImproveSeed(improveAnswerSeed(threadMessagesRef.current, message.id))
  }, [])
  const closeImproveAnswer = useCallback(() => setImproveSeed(null), [])
  const handleRetryChannelDelivery = useCallback(
    (messageId: ConversationMessageId) => retryGithubMutation.mutate(messageId),
    [retryGithubMutation.mutate]
  )

  // ── Header action bar (§2.7) ─────────────────────────────────────────────

  // Create-ticket dialog (conversations only): opened from the header icon,
  // the panel's Ticket card empty slot, or the route's command-bar action —
  // the latter via `createTicketToken`, since only this component holds the
  // conversation data (subject/first message/visitor) the dialog prefills
  // from.
  const [createTicketOpen, setCreateTicketOpen] = useState(false)
  const createTicketTokenRef = useRef(createTicketToken)
  useEffect(() => {
    if (createTicketToken !== undefined && createTicketToken !== createTicketTokenRef.current) {
      createTicketTokenRef.current = createTicketToken
      if (!isTicket && !pairHidden) setCreateTicketOpen(true)
    }
  }, [createTicketToken, isTicket, pairHidden])

  // Save for later (star/bookmark icon, both kinds): the pragmatic thread-
  // level affordance — flags the LATEST message, reusing the same per-message
  // flag primitive the "Saved for later" feed already reads (there is no
  // separate thread-level save row).
  const lastMessage = messages.at(-1)
  const lastMessageFlagged = lastMessage?.flaggedAt != null
  const toggleSaveForLater = useCallback(() => {
    if (!lastMessage) return
    flagMutation.mutate({ messageId: lastMessage.id, flagged: !lastMessageFlagged })
  }, [lastMessage, lastMessageFlagged, flagMutation])

  // Snooze (moon icon, conversations only) — the same preset menu
  // StatusControl used to carry (§2.7 moves it into the header's icon
  // cluster; StatusControl keeps only Open/Closed + the current snoozed-
  // until label).
  const [snoozeCustomOpen, setSnoozeCustomOpen] = useState(false)
  const [snoozeCustomDate, setSnoozeCustomDate] = useState<Date | undefined>(() => tomorrowAt(9))
  const snoozeMutation = useMutation({
    mutationFn: (until: string | null) =>
      snoozeConversationFn({
        data: { conversationId: conversationId ?? INACTIVE_CONVERSATION_ID, until },
      }),
    onSuccess: () => refreshThread(),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToSnoozeConversation',
          defaultMessage: 'Failed to snooze conversation',
        })
      ),
  })
  const snooze = (until: string | null) => snoozeMutation.mutate(until)

  // Block / unblock the visitor (overflow menu, conversations only).
  const { blocked: visitorBlocked } = usePersonBlockStatus(conversation?.visitor.principalId)
  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false)
  const blockStatusKey = conversationPanelQueries.blockStatus(
    conversation?.visitor.principalId as PrincipalId
  ).queryKey
  const blockMutation = useMutation({
    mutationFn: () => blockPersonFn({ data: { principalId: conversation!.visitor.principalId } }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.personBlocked',
          defaultMessage: 'Person blocked',
        })
      )
      void queryClient.invalidateQueries({ queryKey: blockStatusKey })
    },
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.blockFailed',
          defaultMessage: 'Failed to block',
        })
      ),
  })
  const unblockMutation = useMutation({
    mutationFn: () => unblockPersonFn({ data: { principalId: conversation!.visitor.principalId } }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.personUnblocked',
          defaultMessage: 'Person unblocked',
        })
      )
      void queryClient.invalidateQueries({ queryKey: blockStatusKey })
    },
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.unblockFailed',
          defaultMessage: 'Failed to unblock',
        })
      ),
  })

  // Export transcript (overflow menu, both kinds).
  const [exporting, setExporting] = useState(false)
  const exportTranscript = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    try {
      await downloadTranscriptFile(() =>
        isTicket
          ? exportTicketTranscriptFn({ data: { ticketId: ticketId ?? INACTIVE_TICKET_ID } })
          : exportConversationTranscriptFn({
              data: { conversationId: conversationId ?? INACTIVE_CONVERSATION_ID },
            })
      )
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.couldNotExportThe',
          defaultMessage: 'Could not export the transcript. Please try again.',
        })
      )
    } finally {
      setExporting(false)
    }
  }, [exporting, isTicket, ticketId, conversationId, intl])

  // Copy link (overflow menu, both kinds): /admin/inbox?i=<id>.
  const copyLink = useCallback(() => {
    const url = `${window.location.origin}/admin/inbox?i=${item.id}`
    void navigator.clipboard.writeText(url).then(
      () =>
        toast.success(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.linkCopied',
            defaultMessage: 'Link copied',
          })
        ),
      () =>
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.couldNotCopyThe',
            defaultMessage: 'Could not copy the link',
          })
        )
    )
  }, [item.id, intl])

  // Close (conversations) / Resolve (tickets) — the primary button. A
  // conversation close keeps the required-attributes guard (a local
  // RequiredAttributesDialog, mirroring StatusControl's own instance); a
  // ticket resolve sets the workspace's default closed-category status.
  const [closeBlocked, setCloseBlocked] = useState<string[] | null>(null)
  const closeConversationMutation = useMutation({
    mutationFn: (next: 'open' | 'closed') =>
      setConversationStatusFn({
        data: { conversationId: conversationId ?? INACTIVE_CONVERSATION_ID, status: next },
      }),
    onSuccess: (_data, next) => {
      toast.success(intl.formatMessage(closeToastWords(conversation?.channel, next === 'closed')))
      refreshThread()
    },
    onError: (error, next) => {
      const message = error instanceof Error ? error.message : null
      if (message && isMissingRequiredAttributesMessage(message)) setCloseBlocked([message])
      else
        toast.error(intl.formatMessage(closeFailureWords(conversation?.channel, next === 'closed')))
    },
  })
  const resolveTicketMutation = useMutation({
    mutationFn: (statusId: string) =>
      setTicketStatusFn({ data: { ticketId: ticketId ?? INACTIVE_TICKET_ID, statusId } }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.ticketResolved',
          defaultMessage: 'Ticket resolved',
        })
      )
      onChanged()
    },
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToResolveTicket',
          defaultMessage: 'Failed to resolve ticket',
        })
      ),
  })
  // Closing a conversation that still links an OPEN customer ticket asks
  // first (the one-row rule would then hide that open ticket from every
  // default surface): the confirm offers "Resolve ticket and close" vs
  // "Close conversation only". The open-ness check re-reads the link at
  // click time — `staleTime: 0` forces a refetch past the link query's 30s
  // cache, so a ticket resolved (or reopened) seconds ago is never judged
  // from the stale summary. The linked-ticket resolve goes through the
  // shared mutation hook, which seeds the ticket's detail cache the same
  // way the header's own status control does.
  const [closeConfirmTicket, setCloseConfirmTicket] = useState<LinkedTicketSummary | null>(null)
  const [closeCheckPending, setCloseCheckPending] = useState(false)
  const linkedTicketStatusMutation = useSetTicketStatus()
  const primaryActionPending = isTicket
    ? resolveTicketMutation.isPending
    : closeConversationMutation.isPending || closeCheckPending
  const runPrimaryAction = useCallback(() => {
    if (isTicket) {
      const closedStatusId = resolveDefaultClosedStatusId(ticketStatusList)
      if (!closedStatusId) {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.noClosedTicketStatus',
            defaultMessage: 'No closed ticket status is configured',
          })
        )
        return
      }
      resolveTicketMutation.mutate(closedStatusId)
      return
    }
    if (isClosedConversation) {
      closeConversationMutation.mutate('open')
      return
    }
    setCloseCheckPending(true)
    queryClient
      .fetchQuery({
        ...inboxQueries.conversationTicketLink(conversationId ?? INACTIVE_CONVERSATION_ID),
        staleTime: 0,
      })
      .then((linked) => {
        if (linked && !isHiddenTicketLink(linked) && linked.statusCategory !== 'closed')
          setCloseConfirmTicket(linked)
        else closeConversationMutation.mutate('closed')
      })
      // A failed freshness check must not block the close — fall back to the
      // pre-guard behavior (close unconditionally).
      .catch(() => closeConversationMutation.mutate('closed'))
      .finally(() => setCloseCheckPending(false))
  }, [
    isTicket,
    isClosedConversation,
    ticketStatusList,
    resolveTicketMutation,
    closeConversationMutation,
    queryClient,
    conversationId,
    intl,
  ])
  // The close confirm's two non-cancel actions. "Resolve ticket and close"
  // stamps the workspace's resolved closed-category status on the linked
  // ticket first and only then closes — a failed resolve leaves both sides
  // untouched (and the dialog open).
  const closeConfirmPending =
    linkedTicketStatusMutation.isPending || closeConversationMutation.isPending
  const closeConversationOnly = useCallback(() => {
    setCloseConfirmTicket(null)
    closeConversationMutation.mutate('closed')
  }, [closeConversationMutation])
  const resolveTicketAndClose = useCallback(async () => {
    if (!closeConfirmTicket) return
    const statusId = resolveResolvedStatusId(ticketStatusList)
    if (!statusId) {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.noClosedTicketStatus',
          defaultMessage: 'No closed ticket status is configured',
        })
      )
      return
    }
    try {
      await linkedTicketStatusMutation.mutateAsync({
        ticketId: closeConfirmTicket.id,
        statusId: statusId as TicketStatusId,
      })
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.failedToResolveTicket',
          defaultMessage: 'Failed to resolve ticket',
        })
      )
      return
    }
    setCloseConfirmTicket(null)
    closeConversationMutation.mutate('closed')
  }, [
    closeConfirmTicket,
    ticketStatusList,
    linkedTicketStatusMutation,
    closeConversationMutation,
    intl,
  ])

  // Seed an insert into a mode's draft, then remount that editor so the new
  // value is loaded and the cursor lands at its end. The unified RichTextEditor
  // exposes no imperative insert, so every "insert at cursor" affordance (macros,
  // Copilot, the emoji picker) routes through the controlled value + remount key.
  // One seam per converter: plain text (macros/emoji — literal paragraphs) vs
  // Copilot answer (Markdown → real editor nodes, citation markers
  // stripped; see appendAnswerToDraft).
  const insertIntoDraft = useCallback(
    (mode: 'reply' | 'note', append: (prev: ComposerDraft) => ComposerDraft) => {
      if (mode === 'note') {
        drafts.set('note', append)
        setNoteKey((k) => k + 1)
      } else {
        drafts.set('reply', append)
        setReplyKey((k) => k + 1)
      }
    },
    [drafts]
  )
  const insertText = useCallback(
    (mode: 'reply' | 'note', text: string) =>
      insertIntoDraft(mode, (prev) => appendTextToDraft(prev, text)),
    [insertIntoDraft]
  )
  const insertAnswer = useCallback(
    (mode: 'reply' | 'note', text: string) =>
      insertIntoDraft(mode, (prev) => appendAnswerToDraft(prev, text)),
    [insertIntoDraft]
  )
  // Stable reply-mode text insert for the MacroPicker prop.
  const insertMacroBody = useCallback((text: string) => insertText('reply', text), [insertText])

  // The Copilot "Add to composer" seam (COPILOT-SIDEBAR-UX.md B.4) targets
  // the reply composer and may need to flip `noteMode` back first — see
  // use-copilot-insert.ts for the mount-timing fix. It drives the editor
  // through an insertable handle; with the unified editor that handle just
  // seeds the draft (value + remount). Kept in a stable ref so
  // insertFromCopilot's identity — and therefore the detail panel — doesn't
  // churn on every keystroke. Only reached when the conversation detail
  // panel's Copilot tab renders (conversation-only).
  const replyInsertRef = useRef<{ insertText: (text: string) => void } | null>(null)
  replyInsertRef.current = { insertText: (text: string) => insertAnswer('reply', text) }
  const insertFromCopilot = useCopilotInsert({
    noteMode,
    setNoteMode: switchNoteMode,
    replyComposerRef: replyInsertRef,
  })

  // Reply and note render the SAME editor slot, one at a time, so they share
  // one handle ref: whichever is mounted owns it.
  const activeEditorRef = useRef<RichTextEditorHandle | null>(null)
  // True while focus sits on the composer or the send/note-mode buttons
  // around it — i.e. the user hasn't moved on to another control mid-flight,
  // so an async send completion may safely hand focus back to the editor.
  const isSendControlFocused = () => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return true
    return Boolean(el.closest('[data-inbox-composer]'))
  }
  const focusComposerMode = useComposerFocus({
    noteMode,
    setNoteMode: switchNoteMode,
    composerRef: activeEditorRef,
  })
  // A note-only thread has no reply composer to focus, so every request lands
  // on the note one (matching the forced `noteMode` above).
  const [macroPickerOpen, setMacroPickerOpen] = useState(false)
  useImperativeHandle(
    composerRef,
    () => ({
      focusComposer: (mode: ComposerMode) => focusComposerMode(capabilities.reply ? mode : 'note'),
      openMacros: () => {
        // The picker renders only on a reply-capable conversation out of note
        // mode; where it doesn't render there is nothing to open.
        if (!capabilities.macros) return
        switchNoteMode(false)
        setMacroPickerOpen(true)
      },
    }),
    [focusComposerMode, capabilities.reply, capabilities.macros]
  )

  // The picker only renders out of note mode; switching to a note closes it so
  // returning to reply never resurrects a stale open picker.
  useEffect(() => {
    if (noteMode) setMacroPickerOpen(false)
  }, [noteMode])

  const getComposerText = useCallback((mode: ComposerMode) => drafts.get(mode).markdown, [drafts])
  const replaceComposerText = useCallback(
    (mode: ComposerMode, text: string) => {
      const previous = drafts.get(mode)
      const apply = (draft: ComposerDraft) => {
        if (mode === 'note') {
          drafts.set('note', draft)
          setNoteKey((k) => k + 1)
        } else {
          drafts.set('reply', draft)
          setReplyKey((k) => k + 1)
        }
      }
      apply(answerToDraft(text))
      // Replacing the document remounts the editor and clears its native history.
      // Return a full-fidelity restore for the composer's persistent inline Undo.
      return () => apply(previous)
    },
    [drafts]
  )

  // Track each mode's draft from the editor's onChange (json + markdown mirror).
  // The reply keystroke also drives the visitor-facing typing indicator (only
  // when the capability is on — a ticket reply never signals typing); a note
  // is internal, so it never signals typing either way. Both callbacks are
  // stable so the editor's extensions aren't rebuilt on every render.
  //
  // An editor also reports updates that change no text: mounting, and
  // toggling editable, report the blank doc it already held. Those leave the
  // draft as it was, so they neither re-render the thread nor tell the
  // visitor the agent is typing; only a change to the text signals typing.
  // The draft refs move with each accepted update so a second update in the
  // same tick compares against the first rather than the last render.
  const onReplyChange = useCallback(
    (document: EditorDocument) => {
      const json = document.json()
      const previous = drafts.get('reply')
      if (isBlankComposerDoc(json) && isBlankComposerDoc(previous.json)) return
      const markdown = document.markdown()
      drafts.set('reply', { json: json as TiptapContent, markdown })
      if (capabilities.typing && markdown !== previous.markdown) onLocalInput()
    },
    [drafts, onLocalInput, capabilities.typing]
  )
  const onNoteChange = useCallback(
    (document: EditorDocument) => {
      const json = document.json()
      if (isBlankComposerDoc(json) && isBlankComposerDoc(drafts.get('note').json)) return
      drafts.set('note', { json: json as TiptapContent, markdown: document.markdown() })
    },
    [drafts]
  )

  // Enter-to-send routes through onSubmit, so it must be a STABLE callback — an
  // inline arrow would churn the editor's extension identity every keystroke.
  // Read the latest state through a ref refreshed each render. A message is
  // sendable when the doc carries text or an inline image/embed (isEmptyTiptapDoc
  // counts any non-text node as content), OR a file is staged in the tray;
  // `content` is the doc's markdown, `contentJson` the doc (null when it's only
  // an attachment). Text/doc clear optimistically; tray attachments clear in the
  // mutation's onSuccess. `!capabilities.reply` forces note mode regardless of
  // `noteMode`'s own state (defense in depth alongside the effect above).
  const sendRef = useRef<() => void>(() => {})
  sendRef.current = () => {
    const useNote = noteMode || !capabilities.reply
    const draft = drafts.get(useNote ? 'note' : 'reply')
    const empty = isEmptyTiptapDoc(draft.json ?? undefined)
    const hasAttachments = pendingAttachments.length > 0
    const mutation = useNote ? noteMutation : sendMutation
    if ((empty && !hasAttachments) || mutation.isPending || uploading) return
    // Snapshot the draft being cleared so onError can put it back verbatim
    // (remounting the editor via a key bump) — a failed send never loses it.
    const snapshot = draft
    const restoreDraft = () => {
      // The composer stays editable mid-flight, so the user may have typed
      // something new since the send. Never clobber that — instead move the
      // failed text below it with a separator, so both survive. The merge is
      // JSON-first: the remount reads value.json, so a markdown-only merge
      // would render invisible and be dropped on the next edit.
      const current = drafts.get(useNote ? 'note' : 'reply')
      const failedMarkdown = snapshot.markdown
      if (isEmptyTiptapDoc(current.json ?? undefined)) {
        if (useNote) {
          drafts.set('note', snapshot)
          setNoteKey((k) => k + 1)
        } else {
          drafts.set('reply', snapshot)
          setReplyKey((k) => k + 1)
        }
      } else if (failedMarkdown.trim() && snapshot.json) {
        // JSON-first merge: the remount reads value.json, so a markdown-only
        // merge would render invisible and be dropped on the next edit. Take
        // the snapshot's own nodes verbatim — full fidelity (marks, mentions,
        // embeds) with no parsing involved and no server import here.
        const failedContent = (snapshot.json as unknown as { content?: unknown[] }).content ?? []
        const mergedJson = {
          ...(current.json as unknown as Record<string, unknown>),
          content: [
            ...((current.json as unknown as { content?: unknown[] }).content ?? []),
            {
              type: 'paragraph',
              content: [{ type: 'text', text: '— failed to send, kept below —' }],
            },
            ...failedContent,
          ],
        } as TiptapContent
        const merged: ComposerDraft = {
          json: mergedJson,
          markdown: `${current.markdown.replace(/\s+$/, '')}\n\n--- failed to send, kept below ---\n\n${failedMarkdown}`,
        }
        if (useNote) {
          drafts.set('note', merged)
          setNoteKey((k) => k + 1)
        } else {
          drafts.set('reply', merged)
          setReplyKey((k) => k + 1)
        }
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.failedToSendMessageKept',
            defaultMessage: 'Failed to send message. It is kept below your new typing.',
          })
        )
      }
      // The restore remounts the editor (destroying the focused node), so hand
      // focus back once the new instance commits.
      requestAnimationFrame(() => activeEditorRef.current?.focus('end'))
    }
    if (!useNote) replyAttemptId.current ??= toUuid(createId('conversation_message'))
    mutation.mutate({
      content: draft.markdown.trim(),
      contentJson: empty ? null : draft.json,
      attachments: hasAttachments ? pendingAttachments : undefined,
      restoreDraft,
      ...(useNote ? {} : { attemptId: replyAttemptId.current }),
    })
    // Clear in place (no key bump): remounting would destroy the focused node
    // and drop focus to <body>. The view clears imperatively, the draft mirrors
    // it, and focus never leaves the editing surface.
    activeEditorRef.current?.clear()
    if (useNote) {
      drafts.set('note', EMPTY_DRAFT)
    } else {
      drafts.set('reply', EMPTY_DRAFT)
    }
    activeEditorRef.current?.focus('end')
  }
  const onSend = useCallback(() => sendRef.current(), [])

  // Stable handlers for the memoised menus and dialogs below. Every render of
  // this thread (each message, read and conversation event) would otherwise
  // re-render all of them, closed, for nothing.
  const snoozeStable = useStableCallback(snooze)
  const pickCustomSnooze = useCallback(() => {
    setSnoozeCustomDate(tomorrowAt(9))
    // Let the menu finish closing before the dialog grabs focus,
    // so the menu teardown and the dialog focus grab don't fight over it.
    requestAnimationFrame(() => setSnoozeCustomOpen(true))
  }, [])
  const exportTranscriptStable = useStableCallback(() => void exportTranscript())
  const toggleBlock = useStableCallback(() =>
    visitorBlocked ? unblockMutation.mutate() : setBlockConfirmOpen(true)
  )
  const confirmBlock = useStableCallback(() => blockMutation.mutate())
  const openAddParticipant = useCallback(() => setAddParticipantOpen(true), [])
  const openEndDialog = useCallback(() => setEndDialogOpen(true), [])
  const openConvert = useStableCallback(() =>
    setConvertSeed({ title: convertDefaultTitle, content: convertDefaultContent })
  )
  const removeSla = useStableCallback(() => removeSlaMutation.mutate())
  const closeConvertDialog = useCallback((open: boolean) => {
    if (!open) setConvertSeed(null)
  }, [])
  const closeShareDialog = useCallback((open: boolean) => {
    if (!open) setShareMsg(null)
  }, [])
  const closeRequiredAttributes = useCallback(() => setCloseBlocked(null), [])
  const cancelCloseConfirm = useCallback(() => setCloseConfirmTicket(null), [])
  const resolveTicketAndCloseStable = useStableCallback(() => void resolveTicketAndClose())
  const closeConversationOnlyStable = useStableCallback(closeConversationOnly)
  const selectEmoji = useStableCallback((emoji: string) =>
    insertText(noteMode ? 'note' : 'reply', emoji)
  )
  const setComposerMode = useStableCallback((mode: string) => switchNoteMode(mode === 'note'))

  const activeMode: ComposerMode = noteMode || !capabilities.reply ? 'note' : 'reply'
  const addNoteLabel = intl.formatMessage({
    id: 'admin.inbox.agentConversationThread.addNote',
    defaultMessage: 'Add note',
  })
  // Re-renders the thread only when the active draft turns empty or not.
  const activeDraftEmpty = useComposerDraftValue(drafts, activeMode, isEmptyDraft)
  const activePending =
    noteMode || !capabilities.reply ? noteMutation.isPending : sendMutation.isPending
  const sendDisabled =
    (activeDraftEmpty && pendingAttachments.length === 0) || activePending || uploading

  // Render one virtualized row. AgentMessageBubble keeps all the agent-view
  // behaviors (and its data-message-id root) for every kind.
  const issueThread = isNativeIssueChannel(conversation?.channel)
  const renderRow = (row: AdminConversationRow) => {
    switch (row.type) {
      case 'load-older':
        return (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
              className="rounded-full border border-border/60 px-3 py-1 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-50 transition-colors"
            >
              {loadingOlder
                ? intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.loadingOlder',
                    defaultMessage: 'Loading…',
                  })
                : intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.loadEarlier',
                    defaultMessage: 'Load earlier messages',
                  })}
            </button>
          </div>
        )
      case 'unread':
        return <UnreadDivider />
      case 'message': {
        const m = row.message
        return (
          <AgentMessageBubble
            message={m}
            highlighted={m.id === highlightId}
            onOpenPost={onOpenPost}
            onDelete={deleteMutation.mutate}
            canEdit={canEditAgentMessage(m, myPrincipalId, permissions)}
            canDelete={canDeleteAgentMessage(m, myPrincipalId, permissions)}
            onEdit={handleEditMessage}
            onAddFiles={handleAddFiles}
            onRemoveFile={handleRemoveFile}
            mentionItem={item}
            onToggleReaction={handleToggleReaction}
            onToggleFlag={handleToggleFlag}
            onMarkUnread={markUnreadMutation.mutate}
            onRetryChannelDelivery={handleRetryChannelDelivery}
            onSharePost={capabilities.convertToPost ? handleSharePost : undefined}
            onTrackAsPost={capabilities.convertToPost ? handleTrackAsPost : undefined}
            onTrackSuggestion={capabilities.convertToPost ? handleTrackSuggestion : undefined}
            onImproveAnswer={canImproveAnswer(m, permissions) ? handleImproveAnswer : undefined}
            linkPreviews={linkPreviewsEnabled}
            translation={inboxTranslation.translationFor(m)}
            blockState={row.blockState}
            ticketProvenance={isPairThread}
            issueThread={issueThread}
          />
        )
      }
      case 'empty':
        return (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {!isTicket
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.noMessages',
                  defaultMessage: 'No messages yet',
                })
              : capabilities.reply && !isTracker
                ? intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.noReplies',
                    defaultMessage: 'No replies yet. Send the first message to the requester.',
                  })
                : // A back-office or tracker ticket has no requester to write to.
                  intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.noNotes',
                    defaultMessage: 'No notes yet',
                  })}
          </p>
        )
      case 'seen':
        return (
          <p className="pe-1 text-end text-xs text-muted-foreground/50">
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.seen',
              defaultMessage: 'Seen',
            })}
          </p>
        )
      case 'typing':
        return (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground/70">
            <TypingDots />
            <span>
              {intl.formatMessage(
                {
                  id: 'admin.inbox.agentConversationThread.isTyping',
                  defaultMessage: '{name} is typing…',
                },
                {
                  name:
                    conversation?.visitor.displayName ??
                    intl.formatMessage({
                      id: 'admin.inbox.agentConversationThread.visitor',
                      defaultMessage: 'Visitor',
                    }),
                }
              )}
            </span>
          </div>
        )
    }
  }

  if (isLoading) {
    return (
      <div className="flex h-full flex-1 min-w-0">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2.5 border-b border-border/50 px-4 py-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-1/4" />
            </div>
            <Skeleton className="h-8 w-20 shrink-0 rounded-md" />
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-hidden px-5 py-4">
            <div className="flex gap-2.5">
              <Skeleton className="size-7 shrink-0 rounded-full" />
              <Skeleton className="h-16 w-2/3 rounded-lg" />
            </div>
            <div className="flex justify-end">
              <Skeleton className="h-12 w-1/2 rounded-lg" />
            </div>
            <div className="flex gap-2.5">
              <Skeleton className="size-7 shrink-0 rounded-full" />
              <Skeleton className="h-20 w-3/5 rounded-lg" />
            </div>
          </div>
          <div className="px-5 py-3">
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        </div>
      </div>
    )
  }

  // An item may 404 (deleted, or outside the viewer's scope): one not-found
  // state, with nothing to close or reply to. A conversation shows it only for
  // a NotFound answer; any other failure keeps the thread as it is.
  const notFoundTitle = isTicket
    ? ticket
      ? null
      : intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.ticketNotFound',
          defaultMessage: 'Ticket not found',
        })
    : isNotFoundError(convError)
      ? intl.formatMessage({
          id: 'admin.inbox.agentConversationThread.conversationNotFound',
          defaultMessage: 'Conversation not found',
        })
      : null
  if (notFoundTitle) {
    return (
      <div className="flex h-full flex-1 min-w-0 items-center justify-center">
        <EmptyState
          icon={ChatBubbleLeftRightIcon}
          title={notFoundTitle}
          description={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.itMayHaveBeen',
            defaultMessage: 'It may have been deleted or you no longer have access.',
          })}
        />
      </div>
    )
  }

  // The header block differs by kind (§2.5): a conversation keeps its exact
  // identity/status/channel/SLA/CSAT title area; a ticket shows title +
  // reference + type/stage chips. The RIGHT side is the unified action bar
  // (§2.7, M5): a ticket-status pill when the item is or links a ticket, an
  // icon cluster (create ticket / save for later / snooze / overflow), then
  // the primary Close (conversations) / Resolve (tickets) button. Priority/
  // assignee move to the detail panel's Properties row; a below-1680px fallback
  // keeps them reachable below that breakpoint (the panel is xl-only).
  const backButton = (
    <button
      type="button"
      onClick={onBack}
      className="-ms-1 flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted md:hidden md:max-xl:short:flex"
      aria-label={intl.formatMessage({
        id: 'admin.inbox.agentConversationThread.backToList',
        defaultMessage: 'Back to list',
      })}
    >
      <ChevronLeftIcon className="rtl:-scale-x-100 h-5 w-5" />
    </button>
  )
  const headerIconButtonClass =
    'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'

  // The unified action bar's icon cluster + overflow + primary button —
  // identical JSX for both kinds, gated internally by `isTicket`/capabilities.
  const headerActions = (
    <div className="ms-auto flex shrink-0 items-center gap-1">
      {/* Below the inline panel width the details open in a sheet. */}
      {!detailPanelShown && (conversation || ticket) && (
        <DetailsSheetTrigger
          open={detailsSheetOpen}
          onOpen={openDetailsSheet}
          className={headerIconButtonClass}
        />
      )}
      {/* B24: the ticket-status pill's interactivity follows the resolved
          permissions — the full dropdown with `ticket.set_status`, an inert
          read-only chip with view-only, and nothing at all without
          `ticket.view` (panelTicket is then unfetchable anyway). */}
      {panelTicket &&
        (canSetTicketStatus ? (
          <TicketStatusControl ticket={panelTicket} onChanged={refreshThread} />
        ) : (
          <span className="inline-flex items-center px-1.5 py-1">
            <TicketStatusChip status={panelTicket.status} />
          </span>
        ))}
      {!isTicket && showTickets && !panelTicket && !pairHidden && (
        <button
          type="button"
          title={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.createTicket',
            defaultMessage: 'Create ticket',
          })}
          aria-label={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.createTicket',
            defaultMessage: 'Create ticket',
          })}
          onClick={() => setCreateTicketOpen(true)}
          className={headerIconButtonClass}
        >
          <TicketIcon className="h-4 w-4" />
        </button>
      )}
      {lastMessage && (
        <button
          type="button"
          title={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.saveForLater',
            defaultMessage: 'Save for later',
          })}
          aria-label={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.saveForLater',
            defaultMessage: 'Save for later',
          })}
          aria-pressed={lastMessageFlagged}
          onClick={toggleSaveForLater}
          className={headerIconButtonClass}
        >
          {lastMessageFlagged ? (
            <BookmarkSolidIcon className="h-4 w-4 text-amber-500" />
          ) : (
            <BookmarkIcon className="h-4 w-4" />
          )}
        </button>
      )}
      {!isTicket && conversation && (
        <SnoozeMenu
          pending={snoozeMutation.isPending}
          onSnooze={snoozeStable}
          onPickCustom={pickCustomSnooze}
          className={headerIconButtonClass}
        />
      )}
      {/* P2-D.1 inbox translation: manual per-conversation toggle. */}
      {inboxTranslationEnabled && conversation && (
        <button
          type="button"
          onClick={inboxTranslation.toggleEnabled}
          disabled={inboxTranslation.togglePending}
          aria-pressed={inboxTranslation.enabled}
          title={
            inboxTranslation.enabled
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.translationOn',
                  defaultMessage: 'Translation is on for this conversation',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.turnOnTranslation',
                  defaultMessage: 'Turn on translation for this conversation',
                })
          }
          className={cn(
            headerIconButtonClass,
            inboxTranslation.enabled && 'bg-primary/10 text-primary hover:text-primary'
          )}
        >
          <LanguageIcon className="h-4 w-4" />
        </button>
      )}
      <ThreadOverflowMenu
        isTicket={isTicket}
        exporting={exporting}
        onExport={exportTranscriptStable}
        canBlock={!isTicket && !!conversation?.visitor.principalId}
        visitorBlocked={visitorBlocked}
        onToggleBlock={toggleBlock}
        canAddParticipant={!isTicket && !!conversation && !isClosedConversation}
        onAddParticipant={openAddParticipant}
        canEnd={
          !isTicket &&
          !!conversation &&
          !isClosedConversation &&
          channelShowsEndConversation(conversation.channel)
        }
        onEnd={openEndDialog}
        canConvert={!!conversation && capabilities.convertToPost}
        onConvert={openConvert}
        slaPolicyName={!isTicket && conversation?.sla ? conversation.sla.policyName : null}
        removeSlaPending={removeSlaMutation.isPending}
        onRemoveSla={removeSla}
        onCopyLink={copyLink}
        className={headerIconButtonClass}
      />
      <Button
        type="button"
        size="sm"
        variant={replyFirst ? 'outline' : 'default'}
        onClick={runPrimaryAction}
        disabled={primaryActionPending}
      >
        <CheckIcon className="h-4 w-4" />
        {isTicket
          ? intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.resolve',
              defaultMessage: 'Resolve',
            })
          : intl.formatMessage(closeActionWords(conversation?.channel, isClosedConversation))}
      </Button>
    </div>
  )

  const header: ReactNode =
    isTicket && ticket ? (
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/50 px-4 py-3 sm:px-5 short:gap-y-1 short:py-1.5">
        <div className="flex min-w-[6rem] flex-1 items-center gap-2.5">
          {backButton}
          <div className="min-w-0">
            <TicketTitleEditor ticket={ticket} onChanged={onChanged} />
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="font-mono">{ticket.reference}</span>
              <TicketTypeBadge type={ticket.type} />
              <TicketStageChip stage={ticket.stage} />
            </p>
          </div>
        </div>
        {/* Narrow-viewport fallback: Properties live in the detail panel at
            1680px+; below that, priority/assignee stay reachable here. */}
        {!detailPanelShown && <TicketTriageFallback ticket={ticket} onChanged={onChanged} />}
        {headerActions}
      </div>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/50 px-4 py-3 sm:px-5 short:gap-y-1 short:py-1.5">
        <div className="flex min-w-[6rem] flex-1 items-center gap-2.5">
          {backButton}
          <Avatar
            src={conversation?.visitor.avatarUrl ?? null}
            name={
              conversation?.visitor.displayName ??
              intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.visitor',
                defaultMessage: 'Visitor',
              })
            }
            className="size-8 text-xs shrink-0"
          />
          <div className="min-w-0">
            <p dir="auto" className="truncate text-sm font-semibold">
              {conversation?.visitor.displayName ??
                intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.visitor',
                  defaultMessage: 'Visitor',
                })}
            </p>
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground capitalize">
              {isOtherAgentTyping ? (
                <span className="font-medium normal-case text-amber-600">
                  {intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.anotherAgentIsReplying',
                    defaultMessage: 'Another agent is replying…',
                  })}
                </span>
              ) : (
                conversation && formatLabel(intl, STATUS_LABELS, conversation.status)
              )}
              {conversation && <ChannelBadge channel={conversation.channel} />}
              {conversation && <SlaChip sla={conversation.sla} status={conversation.status} />}
              {conversation?.csatRating != null && (
                <CsatBadge
                  rating={conversation.csatRating}
                  className="ms-1.5"
                  wordClassName="hidden xl:inline"
                />
              )}
            </p>
          </div>
        </div>
        {/* Triage controls live in the detail panel at 1680px+; below that
            (panel hidden) they stay in the header. */}
        {conversation && !detailPanelShown && (
          <ConversationTriageFallback
            conversationId={conversationId ?? INACTIVE_CONVERSATION_ID}
            priority={conversation.priority}
            assignedAgent={conversation.assignedAgent}
            status={conversation.status}
            snoozedUntil={conversation.snoozedUntil}
            endReason={conversation.endReason}
            onChanged={refreshThread}
          />
        )}
        {headerActions}
      </div>
    )

  return (
    <div className="flex h-full flex-1 min-w-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col short:overflow-y-auto">
        {header}

        {/* Conversation labels: 1680px+ shows them in the detail panel. Tickets
            have no tags surface (§2.5's capability matrix: "tags,
            conversations only"). */}
        {!isTicket && conversation && conversationId && !detailPanelShown && (
          <ThreadTagsFallback conversationId={conversationId} tags={conversation.tags} />
        )}

        {/* Every attachment in the loaded thread, in message order, so a
            card's click opens the viewer on the whole conversation. Agents
            see internal notes' attachments too — includeInternal. */}
        <ConversationGalleryContext.Provider value={gallery}>
          <ThreadMessages
            rows={rows}
            renderRow={renderRow}
            lastMessageId={lastMessageId}
            skipInitialScroll={skipInitialScroll}
            handleRef={messagesRef}
          />
        </ConversationGalleryContext.Provider>

        {/* P2-D.1 inbox translation: dismissible auto-suggest banner, shown
            above the composer when the customer's detected language differs
            from the viewing teammate's own preference. */}
        {inboxTranslation.showSuggestionBanner && (
          <div className="flex items-center gap-2 border-t border-border/50 bg-primary/5 px-4 py-2 text-xs sm:px-5">
            <LanguageIcon className="h-4 w-4 shrink-0 text-primary" />
            <span className="flex-1 text-foreground/90">
              {intl.formatMessage(
                {
                  id: 'admin.inbox.agentConversationThread.translateOffer',
                  defaultMessage:
                    'This customer writes in {language}. Translate this conversation?',
                },
                { language: inboxTranslation.detectedLanguageLabel }
              )}
            </span>
            <button
              type="button"
              onClick={inboxTranslation.activateFromSuggestion}
              disabled={inboxTranslation.togglePending}
              className="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.translate',
                defaultMessage: 'Translate',
              })}
            </button>
            <button
              type="button"
              onClick={inboxTranslation.dismissSuggestion}
              disabled={inboxTranslation.togglePending}
              aria-label={intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.dismiss',
                defaultMessage: 'Dismiss',
              })}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Inbox translation past the AI allowance: it keeps running (and
            counting), so this is a quiet one-line notice, not a block. */}
        {inboxTranslation.overAllowanceNotice && (
          <p
            role="status"
            className="flex items-center gap-2 border-t border-border/50 px-4 py-1.5 text-xs text-muted-foreground sm:px-5"
          >
            <LanguageIcon className="h-3.5 w-3.5 shrink-0" />
            {inboxTranslation.overAllowanceNotice}
          </p>
        )}

        {/* Composer — no top border: the composer should feel like a
            continuation of the thread, not a separate panel. Horizontal
            padding matches the message rows' `px-5` so the composer and the
            thread above it share the same width. */}
        <div className="px-5 py-3 short:max-h-[45dvh] short:shrink-0 short:overflow-y-auto short:px-3 short:py-1 short:[--thread-input-height:1.5rem]">
          {/* Composer: the Reply/Note switcher gets its own row on top, then the
              editor, the pending attachment tray, then the actions (attach,
              emoji, saved replies) and send — one bordered box, one unified
              control, instead of a separate mode toggle floating above it.
              Enter sends; Shift+Enter inserts a newline. */}
          <div
            // The host's keyboard layer scopes its Esc "leave the composer"
            // binding to this box, so the marker has to enclose both editor
            // modes and every control that can hold focus alongside them.
            data-inbox-composer=""
            className={cn(
              'rounded-lg border px-3 py-2 transition-colors short:py-1',
              noteMode || !capabilities.reply
                ? 'border-amber-400/50 bg-amber-400/5 focus-within:ring-1 focus-within:ring-ring'
                : 'border-border bg-background focus-within:border-ring/60'
            )}
            onPaste={handleComposerPaste}
            onDrop={handleComposerDrop}
          >
            {/* Reply vs internal-note mode — a back_office/tracker ticket has
                no reply capability, so Note is the only mode: hide the
                switcher and force note mode (styled as today's note mode,
                per §2.5). */}
            {capabilities.reply && (
              <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <ComposerModeMenu
                  drafts={drafts}
                  recipient={
                    trackerReplyAll ? undefined : (conversation?.visitor.displayName ?? undefined)
                  }
                  noteMode={noteMode}
                  onModeChange={setComposerMode}
                  replyLabel={intl.formatMessage(
                    trackerReplyAll ? COMPOSER_WORDS.replyAll : COMPOSER_WORDS.reply
                  )}
                />
                {!isTicket && !noteMode && convThread?.email && (
                  <span
                    className="min-w-0 max-w-full truncate text-xs text-muted-foreground"
                    title={convThread.email.replyFrom ?? undefined}
                  >
                    {convThread.email.replyFrom ? (
                      <>
                        {intl.formatMessage(R.iReplyFrom)}{' '}
                        <bdi dir="ltr" className="select-all">
                          {convThread.email.replyFrom}
                        </bdi>
                      </>
                    ) : (
                      intl.formatMessage(R.iUnavailable)
                    )}
                  </span>
                )}
                {replyAllMode && trackerHiddenCount > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {intl.formatMessage(
                      {
                        id: 'admin.inbox.agentConversationThread.trackerLinked',
                        defaultMessage:
                          "{linked, plural, one {# linked ticket} other {# linked tickets}} · includes {hidden} you can't access",
                      },
                      { linked: trackerLinkedCount, hidden: trackerHiddenCount }
                    )}
                  </span>
                )}
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = e.target.files
                // Reply and note both attach via the shared tray — uploaded and
                // sent as `attachments`, then rendered below the bubble.
                if (files && files.length > 0) stageFiles(files)
                e.target.value = ''
              }}
            />
            {/* Reply and Note share the unified RichTextEditor; reply keeps
                @-mentions on (agent surface), note is the team-internal preset.
                Enter sends, Shift+Enter breaks; formatting comes from the editor's
                own bubble/slash/`:` surfaces. Files stay tray-only (paste/drop
                and the paperclip stage files below) — the editor has no
                onImageUpload, so it never inlines a resizableImage. A mounted
                editor owns its text; `value` seeds each (re)mount, so it reads
                the latest draft rather than subscribing to every keystroke. */}
            {noteMode || !capabilities.reply ? (
              <RichTextEditor
                key={`note-${noteKey}`}
                editorRef={activeEditorRef}
                value={drafts.get('note').json ?? ''}
                features={CONVERSATION_NOTE_FEATURES}
                mentionItem={item}
                borderless
                minHeight="var(--thread-input-height, 4.5rem)"
                autofocus={noteKey > 0 ? 'end' : false}
                placeholder={intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.addAnInternalNote',
                  defaultMessage: 'Add an internal note for your team…',
                })}
                className="max-h-64 overflow-y-auto short:max-h-[14dvh]"
                onDocumentChange={onNoteChange}
                onSubmit={onSend}
              />
            ) : (
              <RichTextEditor
                key={`reply-${replyKey}`}
                editorRef={activeEditorRef}
                value={drafts.get('reply').json ?? ''}
                features={CONVERSATION_EDITOR_FEATURES}
                borderless
                minHeight="var(--thread-input-height, 4.5rem)"
                autofocus={replyKey > 0 ? 'end' : false}
                placeholder={
                  replyAllMode
                    ? intl.formatMessage(REPLY_ALL_PLACEHOLDER)
                    : intl.formatMessage(
                        replyPlaceholderWords(conversation?.channel, {
                          closed: isClosedConversation,
                          isTicket,
                        })
                      )
                }
                className="max-h-64 overflow-y-auto short:max-h-[14dvh]"
                onDocumentChange={onReplyChange}
                onSubmit={onSend}
              />
            )}
            <ComposerAttachmentTray
              items={attachmentItems}
              onRemove={removeAttachment}
              onRetry={retryAttachment}
            />
            {/* Live link unfurl while composing (Slack-style) — part of the
                preview tray, gated by the flag + capability. */}
            {linkPreviewsEnabled && (
              <ComposerLinkPreviews drafts={drafts} mode={noteMode ? 'note' : 'reply'} />
            )}
            <div
              className={cn(
                'flex flex-wrap items-center gap-0.5 pt-1',
                activeMode === 'note' ? '@container/note-tools' : '@container/reply-tools'
              )}
            >
              {/* Attach is available in reply and note mode, for both kinds.
                  A tracker's Reply all carries text only. */}
              {!replyAllMode && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-40 transition-colors"
                  aria-label={intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.attachFiles',
                    defaultMessage: 'Attach files',
                  })}
                >
                  <PaperClipIcon className="h-4 w-4" />
                </button>
              )}
              {capabilities.emojiPicker && (
                <EmojiPicker className="size-8" onSelect={selectEmoji} />
              )}
              {/* Send this one note back to the conversation the ticket was
                  opened from, as an internal note there too. Note mode only,
                  and only when the ticket has somewhere to send it — pressed
                  state reads as on, and it releases itself after each send so
                  the choice is never inherited by the next note. */}
              {(noteMode || !capabilities.reply) && canShareNote && (
                <Button
                  type="button"
                  size="sm"
                  variant={shareNoteWithConversation ? 'secondary' : 'ghost'}
                  aria-pressed={shareNoteWithConversation}
                  onClick={() => setShareNoteWithConversation((on) => !on)}
                >
                  <ChatBubbleLeftRightIcon className="size-4" />
                  {(provenanceConversations?.count ?? 0) > 1
                    ? intl.formatMessage(
                        {
                          id: 'admin.inbox.agentConversationThread.shareWithMany',
                          defaultMessage: 'Share with {count} conversations',
                        },
                        { count: provenanceConversations?.count ?? 0 }
                      )
                    : intl.formatMessage({
                        id: 'admin.inbox.agentConversationThread.shareWithOne',
                        defaultMessage: 'Share with conversation',
                      })}
                </Button>
              )}
              {capabilities.macros && !noteMode && conversationId && (
                <MacroPicker
                  conversationId={conversationId}
                  onInsert={insertMacroBody}
                  onApplied={refreshThread}
                  open={macroPickerOpen}
                  onOpenChange={setMacroPickerOpen}
                />
              )}
              {/* Manual workflow runs (§4.6): no dedicated capability flag
                  exists for this — it reuses `capabilities.macros` since both
                  are the same "conversation-only inbox action, not available
                  on a back_office/tracker ticket" shape (see
                  thread-capabilities.ts's doc for what that flag already
                  covers) rather than adding a capability that would always
                  equal `macros` today. */}
              {capabilities.macros && !noteMode && conversationId && (
                <WorkflowRunPicker conversationId={conversationId} onApplied={refreshThread} />
              )}
              <ComposerAiActions
                item={item}
                activeMode={activeMode}
                subscribeDraft={drafts.subscribe}
                getDraftText={getComposerText}
                onReplaceDraftText={replaceComposerText}
              />
              <div className="flex-1" />
              <button
                type="button"
                onClick={onSend}
                disabled={sendDisabled}
                className={cn(
                  'flex shrink-0 items-center justify-center gap-1.5 rounded-md',
                  activeMode === 'note'
                    ? 'ms-auto min-h-8 max-w-full bg-amber-300 px-2.5 py-1 text-xs font-medium text-amber-950 transition-colors enabled:hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800 disabled:bg-amber-200/55 disabled:text-amber-900/80 dark:enabled:hover:bg-amber-200 dark:focus-visible:outline-amber-200 dark:disabled:bg-amber-200/15 dark:disabled:text-amber-100/70 @max-[21rem]/note-tools:max-w-[max(7rem,calc(100%-8rem))] @max-[18rem]/note-tools:gap-1 @max-[18rem]/note-tools:px-2'
                    : 'ms-auto h-8 bg-primary text-primary-foreground transition-opacity disabled:opacity-40',
                  activeMode === 'reply' &&
                    (replyFirst ? 'rounded-full px-4 text-[13px] font-medium' : 'w-8')
                )}
                aria-label={
                  activeMode === 'note'
                    ? addNoteLabel
                    : intl.formatMessage({
                        id: 'admin.inbox.agentConversationThread.sendReply',
                        defaultMessage: 'Send reply',
                      })
                }
              >
                {activeMode === 'note' ? (
                  <>
                    <LockClosedIcon aria-hidden className="size-4 shrink-0" strokeWidth={2} />
                    <span className="[overflow-wrap:anywhere]">{addNoteLabel}</span>
                  </>
                ) : replyFirst ? (
                  intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.send',
                    defaultMessage: 'Send',
                  })
                ) : (
                  <PaperAirplaneIcon className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Convert/share/end dialogs are conversation-only (§2.5 — convert-to-post
          is deferred for tickets, end-conversation has no ticket equivalent,
          the status axis stands in for it instead). Not rendered at all for a
          ticket, so their state (never set by any ticket-only affordance)
          stays inert. */}
      {improveSeed && (
        <Suspense fallback={null}>
          <ImproveAnswerDialog seed={improveSeed} onClose={closeImproveAnswer} />
        </Suspense>
      )}
      {!isTicket && conversationId && (
        <>
          <ConvertToPostDialog
            open={!!convertSeed}
            onOpenChange={closeConvertDialog}
            conversationId={conversationId}
            defaultTitle={convertSeed?.title ?? ''}
            defaultContent={convertSeed?.content ?? ''}
            defaultBoardId={convertSeed?.boardId}
            visitorIsAnonymous={visitorIsAnonymous}
            visitorContactEmail={visitorContactEmail}
            onConverted={refreshThread}
          />
          <SharePostDialog
            open={!!shareMsg}
            onOpenChange={closeShareDialog}
            conversationId={conversationId}
            onShared={refreshThread}
          />
          <EndConversationDialog
            open={endDialogOpen}
            onOpenChange={setEndDialogOpen}
            conversationId={conversationId}
            onEnded={refreshThread}
          />
          <AddParticipantDialog
            open={addParticipantOpen}
            onOpenChange={setAddParticipantOpen}
            conversationId={conversationId}
            sharedTicketNumber={
              !isTicket && linkedTicketSummary && !isHiddenTicketLink(linkedTicketSummary)
                ? linkedTicketSummary.number
                : null
            }
          />
          <CreateTicketDialog
            open={createTicketOpen}
            onOpenChange={setCreateTicketOpen}
            onCreated={onSelectItem}
            conversationId={conversationId}
            defaultTitle={trackConvoTitle}
            defaultRequester={createTicketDefaultRequester}
            onChanged={refreshThread}
          />
          <ConfirmDialog
            open={blockConfirmOpen}
            onOpenChange={setBlockConfirmOpen}
            title={
              conversation?.visitor.displayName
                ? intl.formatMessage(
                    {
                      id: 'admin.inbox.agentConversationThread.blockNamed',
                      defaultMessage: 'Block {name}?',
                    },
                    { name: conversation.visitor.displayName }
                  )
                : intl.formatMessage({
                    id: 'admin.inbox.agentConversationThread.blockThisPerson',
                    defaultMessage: 'Block this person?',
                  })
            }
            description={intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.blockDescription',
              defaultMessage:
                'They will not be able to send new messages or sign in again, and automatic emails to them stop. Your replies still reach them. You can unblock them at any time.',
            })}
            confirmLabel={intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.block',
              defaultMessage: 'Block',
            })}
            variant="destructive"
            isPending={blockMutation.isPending}
            onConfirm={confirmBlock}
          />
          {/* Close-with-open-linked-ticket guard (three actions, so not the
              shared ConfirmDialog — a hand-rolled AlertDialog button trio). */}
          <CloseConfirmDialog
            ticket={closeConfirmTicket}
            channel={conversation?.channel}
            pending={closeConfirmPending}
            canResolveTicket={canSetTicketStatus}
            onCancel={cancelCloseConfirm}
            onCloseOnly={closeConversationOnlyStable}
            onResolveAndClose={resolveTicketAndCloseStable}
          />
          <SnoozeCustomDialog
            open={snoozeCustomOpen}
            onOpenChange={setSnoozeCustomOpen}
            date={snoozeCustomDate}
            onDateChange={setSnoozeCustomDate}
            pending={snoozeMutation.isPending}
            onSnooze={snoozeStable}
          />
        </>
      )}

      <RequiredAttributesDialog messages={closeBlocked} onClose={closeRequiredAttributes} />

      {/* The unified detail panel (§2.7, M5): one panel for both kinds,
          assembled from existing per-kind pieces. */}
      {((!isTicket && conversation) || (isTicket && ticket)) && (
        <InboxDetailPanel
          item={item}
          conversation={conversation}
          receivedAt={isTicket ? undefined : convThread?.email?.receivedAt}
          ticket={panelTicket}
          pairHidden={pairHidden}
          onChanged={refreshThread}
          onSelectItem={onSelectItem}
          onTrackAsFeedback={handleTrackAsFeedback}
          onCreateTicket={handleCreateTicketFromPanel}
          onInsertFromCopilot={insertFromCopilot}
          openCopilotToken={openCopilotToken}
          issuePeople={issuePeople}
          visible={detailPanelShown}
        />
      )}
      {!detailPanelShown && ((!isTicket && conversation) || (isTicket && ticket)) && (
        <DetailsSheet
          open={detailsSheetOpen}
          onOpenChange={setDetailsSheetOpen}
          item={item}
          conversation={conversation}
          receivedAt={isTicket ? undefined : convThread?.email?.receivedAt}
          ticket={panelTicket}
          pairHidden={pairHidden}
          onChanged={refreshThread}
          onSelectItem={selectFromSheet}
          onTrackAsFeedback={handleTrackAsFeedback}
          onCreateTicket={handleCreateTicketFromPanel}
          onInsertFromCopilot={insertFromCopilot}
          issuePeople={issuePeople}
        />
      )}
    </div>
  )
}

// The thread's menus and its two hand-rolled dialogs, memoised on plain props
// and stable handlers: the thread renders on every message, read and
// conversation event, and these stay closed through nearly all of them.
const SnoozeMenu = memo(function SnoozeMenu({
  pending,
  onSnooze,
  onPickCustom,
  className,
}: {
  pending: boolean
  onSnooze: (until: string | null) => void
  onPickCustom: () => void
  className: string
}) {
  const intl = useOptionalIntl()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.snooze',
            defaultMessage: 'Snooze',
          })}
          aria-label={intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.snooze',
            defaultMessage: 'Snooze',
          })}
          disabled={pending}
          className={className}
        >
          <MoonIcon className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onSnooze(inHours(4).toISOString())}>
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.laterToday',
            defaultMessage: 'Later today',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onSnooze(tomorrowAt(9).toISOString())}>
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.tomorrow',
            defaultMessage: 'Tomorrow',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onSnooze(nextMondayAt(9).toISOString())}>
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.nextWeek',
            defaultMessage: 'Next week',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onSnooze(null)}>
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.untilTheyReply',
            defaultMessage: 'Until they reply',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onPickCustom}>
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.pickDateTime',
            defaultMessage: 'Pick a date & time…',
          })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
})

const ThreadOverflowMenu = memo(function ThreadOverflowMenu({
  isTicket,
  exporting,
  onExport,
  canBlock,
  visitorBlocked,
  onToggleBlock,
  canAddParticipant,
  onAddParticipant,
  canEnd,
  onEnd,
  canConvert,
  onConvert,
  slaPolicyName,
  removeSlaPending,
  onRemoveSla,
  onCopyLink,
  className,
}: {
  isTicket: boolean
  exporting: boolean
  onExport: () => void
  canBlock: boolean
  visitorBlocked: boolean
  onToggleBlock: () => void
  canAddParticipant: boolean
  onAddParticipant: () => void
  canEnd: boolean
  onEnd: () => void
  canConvert: boolean
  onConvert: () => void
  /** The conversation's SLA policy, offered for removal; null hides the item. */
  slaPolicyName: string | null
  removeSlaPending: boolean
  onRemoveSla: () => void
  onCopyLink: () => void
  className: string
}) {
  const intl = useOptionalIntl()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={
            isTicket
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.moreTicketActions',
                  defaultMessage: 'More ticket actions',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.moreConversationActions',
                  defaultMessage: 'More conversation actions',
                })
          }
          className={className}
        >
          <EllipsisHorizontalIcon className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onExport}>
          <ArrowDownTrayIcon className="h-3.5 w-3.5" />
          {exporting
            ? intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.exporting',
                defaultMessage: 'Exporting…',
              })
            : intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.exportTranscript',
                defaultMessage: 'Export transcript',
              })}
        </DropdownMenuItem>
        {canBlock && (
          <DropdownMenuItem onClick={onToggleBlock}>
            <NoSymbolIcon className="h-3.5 w-3.5" />
            {visitorBlocked
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.unblockPerson',
                  defaultMessage: 'Unblock person',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.blockPerson',
                  defaultMessage: 'Block person',
                })}
          </DropdownMenuItem>
        )}
        {canAddParticipant && (
          <DropdownMenuItem onClick={onAddParticipant}>
            <UserPlusIcon className="h-3.5 w-3.5" />
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.addCustomer',
              defaultMessage: 'Add customer…',
            })}
          </DropdownMenuItem>
        )}
        {canEnd && (
          <DropdownMenuItem onClick={onEnd}>
            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.endConversation',
              defaultMessage: 'End conversation',
            })}
          </DropdownMenuItem>
        )}
        {canConvert && (
          <DropdownMenuItem onClick={onConvert}>
            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.convertToPost',
              defaultMessage: 'Convert to post',
            })}
          </DropdownMenuItem>
        )}
        {slaPolicyName !== null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onRemoveSla} disabled={removeSlaPending}>
              {intl.formatMessage(
                {
                  id: 'admin.inbox.agentConversationThread.removeSla',
                  defaultMessage: 'Remove SLA ({policy})',
                },
                { policy: slaPolicyName }
              )}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onCopyLink}>
          <LinkIcon className="h-3.5 w-3.5" />
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.copyLink',
            defaultMessage: 'Copy link',
          })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
})

const ComposerModeMenu = memo(function ComposerModeMenu({
  drafts,
  recipient,
  noteMode,
  onModeChange,
  replyLabel: replyLabelProp,
}: {
  drafts: ComposerDrafts
  recipient?: string
  noteMode: boolean
  onModeChange: (mode: string) => void
  /** The customer-facing mode's name: Reply, or Reply all on a tracker. */
  replyLabel?: string
}) {
  const intl = useOptionalIntl()
  const replyLabel = replyLabelProp ?? intl.formatMessage(COMPOSER_WORDS.reply)
  const other = noteMode ? 'reply' : 'note'
  const empty = useComposerDraftValue(drafts, other, isEmptyDraft)
  const caption = noteMode
    ? intl.formatMessage({
        id: 'admin.inbox.composerMode.internal',
        defaultMessage: 'Internal note',
      })
    : recipient
      ? intl.formatMessage(
          { id: 'admin.inbox.composerMode.to', defaultMessage: 'Reply to {name}' },
          { name: recipient }
        )
      : replyLabel
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={caption}
            className={cn(
              'flex min-w-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
              noteMode
                ? 'bg-amber-400/20 text-amber-700 dark:text-amber-300'
                : 'bg-muted text-foreground hover:bg-muted/80'
            )}
          >
            {noteMode ? (
              <svg
                className="hidden size-4 shrink-0 sm:block"
                aria-hidden="true"
                viewBox="0 0 48 48"
                fill="none"
                stroke="#171719"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path fill="#ffe58a" d="M5 5h38v26L31 43H5Z" />
                <path d="M31 43V31h12M12 15h23M12 22h16" />
              </svg>
            ) : (
              <svg
                className="hidden size-4 shrink-0 sm:block"
                viewBox="0 0 88 76"
                fill="none"
                stroke="#111"
                strokeWidth="3.3"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path
                  fill="#f6f6f7"
                  d="M45 38q1-17 19-15 19 3 17 21-1 10-11 15l1 10-12-8q-17-3-14-23Z"
                ></path>
                <path
                  fill="#f7cc29"
                  d="M11 31Q11 8 37 7q30-1 31 23 2 23-27 26L23 67l2-13Q10 49 11 31Z"
                ></path>
                <path strokeWidth="4" d="M24 28h30M24 38h20"></path>
              </svg>
            )}
            <span className="truncate max-w-44">{caption}</span>
            <ChevronDownIcon className="h-3 w-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={noteMode ? 'note' : 'reply'} onValueChange={onModeChange}>
            <DropdownMenuRadioItem value="reply">{replyLabel}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="note">
              {intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.note',
                defaultMessage: 'Note',
              })}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {!empty && (
        <button
          type="button"
          className="ms-auto flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => onModeChange(other)}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-violet-400" />
          <span className="truncate">
            {noteMode
              ? intl.formatMessage({
                  id: 'admin.inbox.composerMode.replyDraft',
                  defaultMessage: 'Reply draft',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.composerMode.noteDraft',
                  defaultMessage: 'Note draft',
                })}
          </span>
        </button>
      )}
    </>
  )
})

const CloseConfirmDialog = memo(function CloseConfirmDialog({
  ticket,
  channel,
  pending,
  canResolveTicket,
  onCancel,
  onCloseOnly,
  onResolveAndClose,
}: {
  /** The open linked ticket the close would leave behind; null keeps it shut. */
  ticket: LinkedTicketSummary | null
  channel: ConversationDTO['channel'] | undefined
  pending: boolean
  canResolveTicket: boolean
  onCancel: () => void
  onCloseOnly: () => void
  onResolveAndClose: () => void
}) {
  const intl = useOptionalIntl()
  const issue = isNativeIssueChannel(channel)
  return (
    <AlertDialog
      open={!!ticket}
      onOpenChange={(o) => {
        if (!o) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage(
              {
                id: 'admin.inbox.agentConversationThread.ticketStillOpen',
                defaultMessage: 'Ticket {number} is still open',
              },
              { number: ticket ? formatTicketNumber(ticket.number) : '' }
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {issue
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.closeIssueWarning',
                  defaultMessage:
                    'Closing the issue leaves the ticket open. With its own inbox row folded into the conversation, it can go stale unnoticed.',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.closeConversationWarning',
                  defaultMessage:
                    'Closing the conversation leaves the ticket open. With its own inbox row folded into the conversation, it can go stale unnoticed.',
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button type="button" variant="secondary" disabled={pending} onClick={onCloseOnly}>
            {issue
              ? intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.closeIssueOnly',
                  defaultMessage: 'Close issue only',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.agentConversationThread.closeConversationOnly',
                  defaultMessage: 'Close conversation only',
                })}
          </Button>
          {/* Resolving the linked ticket requires `ticket.set_status`
              (B24) — without it the mutation can only 403, so the
              combined action is hidden rather than left to error. */}
          {canResolveTicket && (
            <Button type="button" disabled={pending} onClick={onResolveAndClose}>
              {intl.formatMessage({
                id: 'admin.inbox.agentConversationThread.resolveTicketAndClose',
                defaultMessage: 'Resolve ticket and close',
              })}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
})

const SnoozeCustomDialog = memo(function SnoozeCustomDialog({
  open,
  onOpenChange,
  date,
  onDateChange,
  pending,
  onSnooze,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  date: Date | undefined
  onDateChange: (date: Date | undefined) => void
  pending: boolean
  onSnooze: (until: string) => void
}) {
  const intl = useOptionalIntl()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.snoozeUntil',
              defaultMessage: 'Snooze until',
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.theConversationLeavesYour',
              defaultMessage:
                'The conversation leaves your open queue and returns at the time you pick.',
            })}
          </DialogDescription>
        </DialogHeader>
        <SnoozeNaturalInput onResolve={onDateChange} disabled={pending} />
        <DateTimePicker
          value={date}
          onChange={onDateChange}
          minDate={new Date()}
          className="w-full"
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.cancel',
              defaultMessage: 'Cancel',
            })}
          </Button>
          <Button
            disabled={!date || pending}
            onClick={() => {
              if (!date) return
              onSnooze(date.toISOString())
              onOpenChange(false)
            }}
          >
            {intl.formatMessage({
              id: 'admin.inbox.agentConversationThread.snooze',
              defaultMessage: 'Snooze',
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

// The header's narrow-viewport fallbacks. Each is memoised on plain props, so
// the render a keystroke causes (the reply turning sendable or empty) leaves
// them, and the menus inside them, alone.
const ConversationTriageFallback = memo(function ConversationTriageFallback({
  conversationId,
  priority,
  assignedAgent,
  status,
  snoozedUntil,
  endReason,
  onChanged,
}: {
  conversationId: ConversationId
  priority: ConversationDTO['priority']
  assignedAgent: ConversationDTO['assignedAgent']
  status: ConversationDTO['status']
  snoozedUntil: ConversationDTO['snoozedUntil']
  endReason: ConversationDTO['endReason']
  onChanged: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 min-[1680px]:hidden short:hidden">
      <PriorityControl conversationId={conversationId} value={priority} onChanged={onChanged} />
      <AssigneeControl
        conversationId={conversationId}
        assignedAgent={assignedAgent}
        onChanged={onChanged}
      />
      <StatusControl
        conversationId={conversationId}
        status={status}
        snoozedUntil={snoozedUntil}
        endReason={endReason}
        onChanged={onChanged}
      />
    </div>
  )
})

const TicketTriageFallback = memo(function TicketTriageFallback({
  ticket,
  onChanged,
}: {
  ticket: ComponentProps<typeof TicketPriorityControl>['ticket']
  onChanged: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 min-[1680px]:hidden short:hidden">
      <TicketPriorityControl ticket={ticket} onChanged={onChanged} />
      <TicketAssigneeControl ticket={ticket} onChanged={onChanged} />
    </div>
  )
})

const ThreadTagsFallback = memo(function ThreadTagsFallback({
  conversationId,
  tags,
}: ComponentProps<typeof ConversationTagsEditor>) {
  return (
    <div className="flex items-center gap-1.5 border-b border-border/50 px-4 py-2 sm:px-5 min-[1680px]:hidden short:hidden">
      <ConversationTagsEditor conversationId={conversationId} tags={tags} />
    </div>
  )
})

// The sheet the Details button opens below the inline panel width. Memoised
// with its props stable, so a keystroke does not re-render the closed sheet.
const DetailsSheet = memo(function DetailsSheet({
  open,
  onOpenChange,
  ...panelProps
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
} & Omit<ComponentProps<typeof InboxDetailPanel>, 'visible' | 'overlay' | 'openCopilotToken'>) {
  const intl = useOptionalIntl()
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[22rem] max-w-[90vw] gap-0 p-0 sm:max-w-[22rem]">
        <SheetTitle className="sr-only">
          {intl.formatMessage({
            id: 'admin.inbox.agentConversationThread.details',
            defaultMessage: 'Details',
          })}
        </SheetTitle>
        <InboxDetailPanel {...panelProps} visible={open} overlay />
      </SheetContent>
    </Sheet>
  )
})

const DetailsSheetTrigger = memo(function DetailsSheetTrigger({
  open,
  onOpen,
  className,
}: {
  open: boolean
  onOpen: () => void
  className: string
}) {
  const intl = useOptionalIntl()
  return (
    <button
      type="button"
      title={intl.formatMessage({
        id: 'admin.inbox.agentConversationThread.details',
        defaultMessage: 'Details',
      })}
      aria-label={intl.formatMessage({
        id: 'admin.inbox.agentConversationThread.details',
        defaultMessage: 'Details',
      })}
      aria-expanded={open}
      onClick={onOpen}
      className={cn(className, 'min-[1680px]:hidden')}
    >
      <InformationCircleIcon className="h-4 w-4" />
    </button>
  )
})

/**
 * Link previews for the draft being written, from its text once typing
 * pauses. It follows the draft itself, so a keystroke re-renders neither the
 * thread nor the previews.
 */
function ComposerLinkPreviews({ drafts, mode }: { drafts: ComposerDrafts; mode: ComposerMode }) {
  const content = useDebouncedDraftText(drafts, mode, 500)
  return <LinkPreviews content={content} />
}
