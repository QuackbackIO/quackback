import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from 'react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import type { JSONContent } from '@tiptap/core'
import type { EditorDocument } from '@/components/ui/rich-text-editor'
import { cn } from '@/lib/shared/utils'
import {
  buildConversationRows,
  computeBlockStates,
  deriveComposerLock,
  derivePendingBlock,
  hasCsatBlockMessage,
  type ConversationRow,
} from './conversation-rows'
import { BlockTicketFormLoading } from './block-ticket-form-loading'
import { AssistantWorkingTrace, AssistantStreamingBubble } from './assistant-turn'
import {
  BlockButtonsRow,
  BlockCollectField,
  BlockCsatRow,
  type CsatRateOutcome,
  type CsatSubmitOutcome,
  BlockReplyTimeCaption,
} from './block-affordance'
import { BackAtTime, hasBackAtTime } from './back-at-time'
import { CsatFacePicker } from './csat-face-picker'
import { ConversationTeamHeader } from './conversation-team-header'
import type { TeamFace } from './team-facepile'
import type { ReplyTime } from '@/lib/shared/widget/reply-time'
import { ConversationThreadSkeleton } from './conversation-thread-skeleton'
import { SystemEventNotice } from './system-event-notice'
import { conversationAvailable } from '@/lib/shared/conversation/presence'
import { ArrowUpIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import { ChatBubbleLeftRightIcon, PaperClipIcon, BookOpenIcon } from '@heroicons/react/24/outline'
import type { ConversationId } from '@quackback/ids'
import { Avatar } from '@/components/ui/avatar'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TypingDots } from '@/components/shared/typing-dots'
import { personalizeMessage, firstNameOf } from '@/lib/shared/conversation/personalize'
import { shownGreeting } from '@/lib/shared/conversation/default-greeting'
import { useConversationStream } from '@/lib/client/hooks/use-conversation-stream'
import { useConversationTyping } from '@/lib/client/hooks/use-conversation-typing'
import { useAssistantTurn } from '@/lib/client/hooks/use-assistant-turn'
import {
  useConversationComposerAttachments,
  type ComposerUploadFn,
} from '@/lib/client/hooks/use-conversation-composer-attachments'
import { ComposerAttachmentTray } from '@/components/shared/composer-attachment-tray'
import {
  ConversationGalleryContext,
  useGalleryValue,
} from '@/components/shared/files/conversation-gallery'
import { VISITOR_CONVERSATION_FEATURES } from '@/components/conversation/conversation-editor-features'
import { VisitorMessageBubble } from '@/components/conversation/visitor-message-bubble'
import {
  ThreadViewport,
  docHasContentNode,
  useComposerDoc,
  useComposerDocValue,
  useDebouncedComposerText,
  useMarkReadOnIncoming,
  useOlderMessages,
  useThreadVirtualizer,
  useTypingSender,
  type ComposerDocStore,
} from '@/components/conversation/thread'
import {
  applyVisitorThreadEvent,
  appendSentVisitorMessage,
  markSurveyAnswered,
  prependOlderVisitorMessages,
  type VisitorThreadCache,
} from '@/components/conversation/events-reducer'
import { refreshVisitorUnreadCounts } from '@/lib/client/conversation/visitor-read'
import { useHostShown } from '@/lib/client/hooks/use-host-shown'
import { conversationKeys } from '@/components/conversation/query-keys'
import type { EmbedOpenMode } from '@/components/shared/quackback-embed-card'
import { LinkPreviews } from '@/components/shared/link-preview-card'
import type {
  ConversationMessageDTO,
  ConversationStreamEvent,
} from '@/lib/shared/conversation/types'
import { CSAT_FACES, CSAT_RATING_MESSAGES } from '@/lib/shared/db-types'
import type { BlockReplyMetadata } from '@/lib/shared/db-types'
import { useVisitorSurfaceRpc } from '@/lib/client/visitor-surface-rpc'
import { getWidgetCapabilitiesFn } from '@/lib/server/functions/widget-capabilities'
import { TicketHeaderCard } from './ticket-header-card'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import type { RequesterTicketDTO } from '@/lib/server/domains/tickets'

/** A message's time of day, e.g. "3:04 PM". */
const TIME_LABEL: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }

const NO_HEADERS = (): Record<string, string> => ({})
const ALWAYS_READY = async (): Promise<boolean> => true
const NO_TEAM: TeamFace[] = []
const EMPTY_MESSAGES: ConversationMessageDTO[] = []

function latestTicketEvent(messages: readonly ConversationMessageDTO[]) {
  return messages.findLast(
    (message) =>
      message.systemEvent?.kind === 'ticket_created' ||
      message.systemEvent?.kind === 'ticket_status_changed'
  )?.id
}

/**
 * Whether a send was refused because the conversation is closed and the
 * workspace does not let a reply reopen it. Reads the refusal's code: in the
 * browser a typed server error is a plain Error carrying `code`
 * (typed-error-serialization.ts).
 */
function isClosedConversationRefusal(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 'CONVERSATION_CLOSED'
  )
}
const NO_HELP_RESULTS: Array<{ slug: string; title: string }> = []

// The full rich-text editor pulls in lowlight's syntax-highlighting grammars
// (a meaningful chunk) that the composer doesn't need until it's actually
// rendered — deferred to its own chunk via React.lazy so it's not part of the
// widget/portal shell's initial bundle. The Suspense fallback below (a plain,
// disabled-looking placeholder matching the editor's own dimensions) keeps the
// composer's layout stable while that chunk loads.
const LazyRichTextEditor = lazy(() =>
  import('@/components/ui/rich-text-editor').then((m) => ({ default: m.RichTextEditor }))
)

// The ticket form a workflow's send_ticket_form block posts renders only in a
// thread that has one, and it brings the ticket field renderer, its form hook
// and the shared validator. Deferred to its own chunk so none of that is on the
// widget's or portal's first load; the fallback is the form's own loading row.
const LazyBlockTicketForm = lazy(() =>
  import('./block-ticket-form').then((m) => ({ default: m.BlockTicketForm }))
)

// Cheap plain-text extraction from a TipTap JSON doc — drives the send-gate,
// the typing indicator, the help-search query, and the link-preview scanner.
// Deliberately NOT a markdown serialization: reading the editor's markdown
// would run the recursive @tiptap/markdown walk on every keystroke, overkill
// for what's ultimately just an emptiness/substring check.
function tiptapPlainText(doc: JSONContent | null | undefined): string {
  if (!doc?.content) return ''
  const parts: string[] = []
  const walk = (node: JSONContent) => {
    if (node.type === 'text') {
      parts.push(node.text ?? '')
      return
    }
    if (node.type === 'hardBreak') {
      parts.push('\n')
      return
    }
    node.content?.forEach(walk)
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'blockquote') {
      parts.push('\n')
    }
  }
  doc.content.forEach(walk)
  return parts.join('')
}

export interface VisitorConversationThreadPresence {
  agentsOnline: boolean
  withinOfficeHours: boolean | null
  nextOpenAt: string | null
}

export interface VisitorConversationThreadProps {
  /** Which thread to open: an id opens that thread, 'new' starts a fresh one,
   *  undefined resumes the visitor's active/most-recent thread. */
  conversationTarget?: ConversationId | 'new'
  /** When true, render link preview cards below message bubbles. */
  linkPreviews?: boolean
  /** Auth headers attached to every server call. The widget injects its Bearer
   *  token; portal/session surfaces ride on cookies and pass nothing. */
  getAuthHeaders?: () => Record<string, string>
  /** Ensure an authenticated session exists before a send or upload (the widget
   *  lazily mints anonymous sessions). Session surfaces omit it (always ready). */
  ensureSession?: () => Promise<boolean>
  /** Bumps when the underlying principal changes; reloads the thread. */
  sessionVersion?: number | string
  /** The visitor's own identity, for their bubbles' name/avatar. */
  currentUser?: { name?: string | null; avatarUrl?: string | null } | null
  /** Upload one attached file, resolving to its stored UploadedFile. Carries
   *  the surface's own endpoint/headers/session-minting; failures surface on
   *  the tile that failed. */
  uploadFile: ComposerUploadFn
  /** Team availability (online agents / office hours), owned by the surface so
   *  every sibling view shares one poll. */
  presence: VisitorConversationThreadPresence
  /** Teammates shown beside the team name in the built-in header. */
  team?: TeamFace[]
  /** The messenger's usual reply time as the surface knows it, so the header
   *  words it right before the thread loads; a loaded value takes over. */
  replyTime?: ReplyTime
  /** Live agent activity observed on the stream (message/typing) — lets the
   *  surface mark agents present in its own presence cache. */
  onAgentActivity?: () => void
  /** Optional help-article deflection while composing the first message. */
  helpSearch?: {
    search: (q: string, signal: AbortSignal) => Promise<Array<{ slug: string; title: string }>>
    onSelect: (slug: string) => void
  }
  /** How embedded post cards open. The widget's iframe opens a new tab. */
  embedOpenMode?: EmbedOpenMode
  /** Render the built-in header row (assistant identity / team header).
   *  The widget passes false — its shell shows the same content in the top
   *  bar beside the back button, keeping one header row like the reference
   *  messengers. The portal keeps the built-in row. */
  showHeader?: boolean
  /** Notified when the first send creates the conversation. */
  onConversationStarted?: (id: ConversationId) => void
  /** Notified with whether a reply can reach this visitor by email: false
   *  until the thread loads, then the server's verdict. A surface that draws
   *  its own team header (the widget's, with `showHeader` false)
   *  words its away copy from it. */
  onReplyByEmailChange?: (canReplyByEmail: boolean) => void
  /** Notified with the email a visitor gives in the in-thread ticket form,
   *  once the ticket is filed. The widget reports it to the host page. */
  onEmailSubmitted?: (email: string) => void
  /**
   * Focus the composer as soon as it mounts. The surface decides: a "new
   * conversation" landing on a desktop host wants the cursor in the box; a
   * resumed thread (reading, not writing) or a mobile host (software keyboard
   * would cover the thread) does not.
   */
  autofocusComposer?: boolean
  /** The widget's messenger is narrow — attachment cards render as compact
   *  rows there. The portal Support tab is wide and leaves this at its
   *  default. */
  compact?: boolean
  /** Text the composer starts with on its first mount; a send clears it as usual. */
  initialDraft?: string
}

/** How long the "sending too quickly" notice stays when the refusal names no wait. */
const DEFAULT_SEND_WAIT_SECONDS = 30
const MAX_SEND_WAIT_SECONDS = 300

/**
 * The seconds to wait when a send was refused for going too fast, or null for
 * any other failure. Reads the refusal's code: in the browser a typed server
 * error is a plain Error carrying `code` and `retryAfter`
 * (typed-error-serialization.ts).
 */
function sendWaitSeconds(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null
  const { code, retryAfter } = error as { code?: unknown; retryAfter?: unknown }
  if (code !== 'RATE_LIMITED') return null
  const seconds =
    typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter : DEFAULT_SEND_WAIT_SECONDS
  return Math.min(Math.ceil(seconds), MAX_SEND_WAIT_SECONDS)
}

/**
 * The notice a visitor sees after sending too fast. It shows for the wait the
 * server named, and a send that goes through clears it early.
 */
function useSendThrottleNotice() {
  const [active, setActive] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setActive(false)
  }, [])
  const noteFailure = useCallback((error: unknown) => {
    const seconds = sendWaitSeconds(error)
    if (seconds === null) return
    if (timer.current) clearTimeout(timer.current)
    setActive(true)
    timer.current = setTimeout(() => {
      timer.current = null
      setActive(false)
    }, seconds * 1000)
  }, [])
  return useMemo(() => ({ active, clear, noteFailure }), [active, clear, noteFailure])
}

/** Stream events whose effect a thread refetch's snapshot could undo. */
const SNAPSHOT_EVENT_KINDS: ReadonlySet<ConversationStreamEvent['kind']> = new Set([
  'message',
  'message_edited',
  'message_deleted',
  'conversation',
])

/**
 * The visitor side of a conversation: virtualized thread, live SSE updates,
 * composer (rich text + file attachments + emoji), pre-chat email capture,
 * team header, offline hints, and the post-conversation CSAT prompt.
 *
 * Shared by the widget messenger tab and the portal Support tab — every
 * surface-specific dependency (auth headers, session minting, presence,
 * uploads, help search) comes in through props. Built on the shared thread
 * core (components/conversation): the message model lives in the query cache
 * and stream events apply through the pure events reducer.
 */
export function VisitorConversationThread({
  conversationTarget,
  linkPreviews = false,
  getAuthHeaders = NO_HEADERS,
  ensureSession = ALWAYS_READY,
  sessionVersion = 0,
  currentUser,
  uploadFile,
  presence,
  team = NO_TEAM,
  replyTime: surfaceReplyTime,
  onAgentActivity,
  helpSearch,
  embedOpenMode = 'newTab',
  showHeader = true,
  onConversationStarted,
  onReplyByEmailChange,
  onEmailSubmitted,
  autofocusComposer = false,
  compact = false,
  initialDraft,
}: VisitorConversationThreadProps) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const queryClient = useQueryClient()
  const rpc = useVisitorSurfaceRpc()
  const firstName = firstNameOf(currentUser?.name)

  const [loading, setLoading] = useState(true)
  // The skeleton belongs to the first load. Sending to an existing thread
  // needs a confirmed destination on every session change and retry.
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{
    sessionVersion: number | string
    conversationTarget?: ConversationId | 'new'
    attempt: number
    failed: boolean
  }>()
  const readPending =
    settled?.attempt !== attempt ||
    settled.sessionVersion !== sessionVersion ||
    settled.conversationTarget !== conversationTarget
  const loadFailed = !readPending && settled.failed
  const [conversationId, setConversationId] = useState<ConversationId | null>(null)
  // The conversation the FIRST send created. A fresh visitor's first send
  // mints their anonymous session, which bumps sessionVersion and re-runs the
  // load effect; for a 'new' target that reload would reset to the greeting
  // state and wipe the just-sent message. Remembering the created id lets the
  // reload fetch the real thread instead.
  const createdConversationIdRef = useRef<ConversationId | null>(null)
  const [welcomeMessage, setWelcomeMessage] = useState<string | null>(null)
  const [offlineMessage, setOfflineMessage] = useState<string | null>(null)
  // The pair's ticket (converged Messages surface): set from the thread load,
  // refreshed from ticket events on the stream or in catch-up pages. Null = no pair,
  // no header card — a plain chat is completely untouched by ticket-ness.
  const [linkedTicket, setLinkedTicket] = useState<RequesterTicketDTO | null>(null)
  // How the viewer reaches the thread: their own, or a customer ticket shared
  // with them. A participant replies but never answers the thread's blocks or
  // rates it, and sees the requester's (and other customers') messages as
  // theirs, not their own.
  const [viewerRole, setViewerRole] = useState<'owner' | 'participant'>('owner')
  const [viewerPrincipalId, setViewerPrincipalId] = useState<string | null>(null)
  // The ref belongs to one load of a thread. Reopening even the same thread
  // gives it a new identity, so an old page or ticket response cannot win.
  const ticketThread = useRef<{
    conversationId: ConversationId
    read?: { eventId: string }
  } | null>(null)
  const [teamName, setTeamName] = useState<string | null>(null)
  // The messenger's usual reply time (header line + reply-time caption): the
  // thread load's value, else the surface's.
  const [loadedReplyTime, setLoadedReplyTime] = useState<ReplyTime | undefined>(undefined)
  const replyTime = loadedReplyTime ?? surfaceReplyTime
  // AI-assistant display identity (fronts new conversations); null when disabled.
  const [assistant, setAssistant] = useState<{
    name: string
    avatarUrl: string | null
  } | null>(null)
  // Pre-chat email capture (anonymous visitors). Data-driven: identified
  // visitors come back with visitorHasEmail=true, so the prompt never shows.
  // Whether an offline reply could actually reach this visitor by email — drives
  // the offline copy so the surface never promises email it can't send.
  const [canEmailReply, setCanEmailReply] = useState(false)
  // Whether the in-thread ticket form asks for an email: only an anonymous
  // visitor with none on file. Asks until the thread load says otherwise.
  const [ticketFormAsksEmail, setTicketFormAsksEmail] = useState(true)
  useEffect(() => {
    onReplyByEmailChange?.(canEmailReply)
  }, [canEmailReply, onReplyByEmailChange])
  // Whether a reply reopens a closed conversation. False when the workspace
  // prevents replies to closed conversations, or once a send was refused
  // because the conversation is closed: the closed notice then says to start
  // a new conversation instead of "reply to reopen".
  const [reopensOnReply, setReopensOnReply] = useState(true)
  // A send was just refused for that reason: the notice is raised (an alert,
  // in the foreground colour) so the refusal shows even when it was already
  // on screen. The next send that goes through lowers it.
  const [closedRefusal, setClosedRefusal] = useState(false)
  // Whether the visitor rated in THIS session — enables the optional comment
  // follow-up. A returning, already-rated visitor goes straight to "thanks".
  const [csatJustRated, setCsatJustRated] = useState(false)
  const [csatCommentDone, setCsatCommentDone] = useState(false)
  const [csatComment, setCsatComment] = useState('')
  // Composer is a rich TipTap doc (inline images + post embeds): the shared
  // composer-doc store (plain text gates send + drives help-search/typing; the
  // doc persists as contentJson; the reset signal clears the editor on send).
  // Typing writes the store without re-rendering this thread.
  const composer = useComposerDoc()
  const [initialDraftDoc] = useState<JSONContent | undefined>(() => {
    const text = initialDraft?.trim()
    if (!text) return undefined
    const doc: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    }
    composer.draft.set(text, doc)
    return doc
  })
  const [sending, setSending] = useState(false)
  const sendThrottle = useSendThrottleNotice()
  // Phase C conversational block layer: the block message currently awaiting
  // its structured-send response — the optimistic tap-disable (contract
  // idempotency: a losing double-tap must never fire a second send). Cleared
  // whether the send lands or fails; a failure leaves the affordance
  // tappable again for a retry, matching every other send path in this file.
  const [submittingBlockId, setSubmittingBlockId] = useState<string | null>(null)

  const scrollViewportRef = useRef<HTMLDivElement>(null)
  // Monotonic CSAT submit counter: a later submit (comment) bumps it so a stale
  // rating-request failure can't roll back state the visitor has moved past.
  const csatSubmitGenRef = useRef(0)
  const ratingWriteRef = useRef<{ conversationId: ConversationId; pending: boolean } | null>(null)

  // The thread's message model lives in the query cache (written by the load
  // below + the reducer): messages, backfill cursor, the agent read watermark,
  // status, and CSAT. A skipToken query subscribes without ever fetching.
  const { data: thread } = useQuery<VisitorThreadCache>({
    queryKey: conversationKeys.visitorThread(conversationId),
    queryFn: skipToken,
    staleTime: Infinity,
  })
  const messages = thread?.messages ?? EMPTY_MESSAGES
  const gallery = useGalleryValue(messages)
  const hasMoreOlder = thread?.hasMore ?? false
  const agentReadAt = thread?.agentLastReadAt ?? null
  const visitorReadAt = thread?.visitorLastReadAt ?? null
  const conversationStatus = thread?.status ?? null
  const csatRating = thread?.csatRating ?? null

  // Realtime transport for this deployment (boot handshake). 'poll' hosts and
  // hosts where SSE degrades fall back to the polling refetch below. Cached for
  // the session — it's a deployment property, not per-conversation.
  const { data: capabilities } = useQuery({
    queryKey: ['widget-capabilities'],
    queryFn: () => getWidgetCapabilitiesFn(),
    staleTime: Infinity,
  })

  const sendTyping = useTypingSender(conversationId, getAuthHeaders)
  const { remoteTyping, onLocalInput, onRemoteTyping, clearRemoteTyping } =
    useConversationTyping(sendTyping)
  const {
    assistantActivity,
    assistantStream,
    onAssistantActivity,
    onAssistantDelta,
    clearAssistantTurn,
  } = useAssistantTurn()

  // Every attached file stages its own tray tile with its own progress/error
  // (no toast on visitor surfaces) — uploadFile already carries the surface's
  // endpoint/headers/session-minting (the widget's flavour mints an anonymous
  // session on first use, GH #464).
  const {
    items: attachmentItems,
    attachments: pendingAttachments,
    addFiles,
    remove: removeAttachment,
    retry: retryAttachment,
    clear: clearAttachments,
    uploading,
  } = useConversationComposerAttachments(uploadFile)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const composerPlaceholder = intl.formatMessage({
    id: 'widget.messenger.placeholder',
    defaultMessage: 'Message...',
  })

  // Only the JSON is read: the send gate needs its text on every edit (see
  // tiptapPlainText above for why not the markdown). Also drives the typing
  // indicator, same as onLocalInput did for the old composer.
  const handleEditorChange = useCallback(
    (document: EditorDocument) => {
      const json = document.json()
      composer.draft.set(tiptapPlainText(json).trim(), json)
      onLocalInput()
    },
    [composer.draft, onLocalInput]
  )

  // Pasting/dropping a file routes to the attachment tray, matching the
  // paperclip button — RichTextEditor has no onImageUpload wired for visitors
  // (files stay tray-only here, never inlined), so this replicates what the
  // old composer's own paste/drop interception did. Paste still works for an
  // image from the clipboard; drop/paste now accept any file.
  const handleComposerPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      void addFiles(files)
    },
    [addFiles]
  )
  const handleComposerDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      void addFiles(files)
    },
    [addFiles]
  )

  // A different thread reopens its stream and catches up automatically.
  // A session refresh of the same thread leaves the stream open. Read the
  // latest id here since a first send can finish during the reload.
  const catchUpAfterReload = useEffectEvent(() => {
    if (conversationId && ticketThread.current?.conversationId === conversationId) {
      void refreshMessages()
    }
  })

  // Initial load — resumes an existing conversation for the current principal
  // (works without forcing a session: getMyConversationFn returns just the greeting when
  // there's no session yet). Re-keyed on sessionVersion so it reloads after
  // identify swaps the actor.
  useEffect(() => {
    let cancelled = false
    const request =
      conversationTarget === 'new' ? null : { sessionVersion, conversationTarget, attempt }
    void (async () => {
      try {
        // 'new' → null (blank greeting) until the first send creates a thread,
        // then that thread; an id → that thread; undefined → active.
        const effectiveTarget =
          conversationTarget === 'new'
            ? (createdConversationIdRef.current ?? null)
            : (conversationTarget ?? undefined)
        const res = await rpc.getMyConversation({
          data: { conversationId: effectiveTarget, locale: intl.locale },
          headers: getAuthHeaders(),
        })
        if (cancelled) return
        if (request) setSettled({ ...request, failed: false })
        // A 'new'-target reload can race the first send (minting the anonymous
        // session bumps sessionVersion mid-send): if the send has created a
        // thread meanwhile, drop this stale greeting-only response instead of
        // wiping the just-sent message — the send path owns the state.
        if (!res.conversation && createdConversationIdRef.current) return
        setWelcomeMessage(res.welcomeMessage)
        setOfflineMessage(res.offlineMessage)
        setTeamName(res.teamName)
        setLoadedReplyTime(res.replyTime)
        setAssistant(res.assistant ?? null)
        setCanEmailReply(res.canEmailVisitor)
        setTicketFormAsksEmail(res.ticketFormAsksEmail)
        setReopensOnReply(res.reopensOnReply !== false)
        setLinkedTicket(res.linkedTicket ?? null)
        setViewerRole(res.viewerRole === 'participant' ? 'participant' : 'owner')
        setViewerPrincipalId(res.viewerPrincipalId ?? null)
        const conv = res.conversation
        // The server loads the ticket and messages in parallel. The first
        // catch-up must still check the latest event in that initial page.
        ticketThread.current = conv ? { conversationId: conv.id as ConversationId } : null
        if (conv) {
          // Snapshot the thread into the query cache; stream events and sends
          // apply on top of it through the events reducer.
          queryClient.setQueryData(conversationKeys.visitorThread(conv.id as ConversationId), {
            messages: res.messages,
            hasMore: res.hasMore,
            agentLastReadAt: conv.agentLastReadAt ?? null,
            visitorLastReadAt: conv.visitorLastReadAt ?? null,
            status: conv.status ?? null,
            csatRating: conv.csatRating ?? null,
          } satisfies VisitorThreadCache)
        }
        setConversationId((conv?.id as ConversationId | undefined) ?? null)
      } catch {
        if (!cancelled && request) setSettled({ ...request, failed: true })
      } finally {
        if (!cancelled) {
          setLoading(false)
          catchUpAfterReload()
        }
      }
    })()
    return () => {
      cancelled = true
      // Discard in-flight responses now, but keep the displayed thread able
      // to poll in case the next session load fails.
      const previous = ticketThread.current
      if (previous) ticketThread.current = { conversationId: previous.conversationId }
    }
    // getAuthHeaders is identity-stable per surface; sessionVersion is the reload key.
  }, [sessionVersion, conversationTarget, attempt])

  // Count both stream events and confirmed sends that a pending read
  // could undo. A polling visitor never gets a stream echo of their send.
  // Typing and assistant progress do not affect the snapshot.
  const streamEventCountRef = useRef(0)

  // Both delivery paths can bring the same ticket change. Only read a
  // new event once, and discard a response overtaken by a newer change or
  // thread load. A failed read can be retried on the next catch-up.
  const refreshLinkedTicket = useCallback(
    (events: readonly ConversationMessageDTO[]) => {
      const thread = ticketThread.current
      if (!conversationId || thread?.conversationId !== conversationId) return
      const eventId = latestTicketEvent(events)
      if (!eventId || thread.read?.eventId === eventId) return
      const read = { eventId }
      thread.read = read
      void rpc
        .getConversationLinkedTicket({
          data: { conversationId },
          headers: getAuthHeaders(),
        })
        .then((ticket) => {
          if (ticketThread.current === thread && thread.read === read)
            setLinkedTicket(ticket ?? null)
        })
        .catch(() => {
          if (thread.read === read) thread.read = undefined
        })
    },
    [conversationId, getAuthHeaders, rpc]
  )

  // Refetch the authoritative thread (messages, status and rating) to catch up
  // on anything the stream did not deliver: when it opens or reopens, on a
  // poll, or when a hidden message is shown again. A refetch that a stream
  // event overtook is thrown away and read again, so it never undoes that
  // event (bounded, so a busy thread still settles on the stream).
  const refreshMessages = useCallback(async () => {
    const thread = ticketThread.current
    if (!conversationId || thread?.conversationId !== conversationId) return
    for (let attempt = 0; attempt < 3; attempt++) {
      const eventsBefore = streamEventCountRef.current
      const ratingBefore = ratingWriteRef.current
      const wasSaving = ratingBefore?.pending
      let page: Awaited<ReturnType<typeof rpc.listConversationMessages>>
      try {
        page = await rpc.listConversationMessages({
          data: { conversationId },
          headers: getAuthHeaders(),
        })
      } catch {
        return /* keep the current thread */
      }
      if (ticketThread.current !== thread) return
      if (streamEventCountRef.current !== eventsBefore) continue
      refreshLinkedTicket(page.messages)
      queryClient.setQueryData(
        conversationKeys.visitorThread(conversationId),
        (prev: VisitorThreadCache | undefined) => {
          // A read overlapping a write can still say "unrated" after the visitor
          // started typing. Keep the rating, but apply new messages and reopens.
          const rating = ratingWriteRef.current
          const keepRating =
            page.status === 'closed' &&
            page.csatRating == null &&
            rating?.conversationId === conversationId &&
            (wasSaving || rating !== ratingBefore)
          return {
            agentLastReadAt: null,
            visitorLastReadAt: null,
            ...prev,
            messages: page.messages,
            hasMore: page.hasMore,
            status: page.status ?? prev?.status ?? null,
            csatRating:
              page.status && !keepRating ? (page.csatRating ?? null) : (prev?.csatRating ?? null),
          }
        }
      )
      return
    }
  }, [conversationId, getAuthHeaders, queryClient, refreshLinkedTicket])

  // Prepend an older page (keyset cursor = oldest loaded message id).
  const { loadingOlder, loadOlder } = useOlderMessages({
    conversationId,
    messages,
    getHeaders: getAuthHeaders,
    onPage: (page) => {
      if (!conversationId) return
      queryClient.setQueryData(
        conversationKeys.visitorThread(conversationId),
        (prev: VisitorThreadCache | undefined) => prependOlderVisitorMessages(prev, page)
      )
    },
  })

  useConversationStream({
    enabled: conversationId != null,
    resetKey: conversationId ?? '',
    // 'poll' hosts skip SSE entirely; 'live' streams and degrades to the same
    // refetch on repeated failure (the connection cap, an SSE-hostile proxy).
    mode: capabilities?.chat.mode ?? 'live',
    poll: refreshMessages,
    pollIntervalMs: capabilities?.chat.pollIntervalMs,
    buildUrl: async () => {
      if (!conversationId) return null
      try {
        const { token } = await rpc.mintConversationStreamToken({ headers: getAuthHeaders() })
        if (!token) return null
        return `/api/chat/stream?conversationId=${encodeURIComponent(
          conversationId
        )}&token=${encodeURIComponent(token)}`
      } catch {
        return null
      }
    },
    onEvent: (evt) => {
      if (SNAPSHOT_EVENT_KINDS.has(evt.kind)) streamEventCountRef.current++
      // Cache-shaped updates (message/read/deleted/conversation) route through
      // the pure reducer; typing + presence side effects stay here.
      if (conversationId) {
        queryClient.setQueryData(
          conversationKeys.visitorThread(conversationId),
          (prev: VisitorThreadCache | undefined) =>
            applyVisitorThreadEvent(prev, evt, conversationId)
        )
      }
      if (evt.kind === 'message' && evt.message.senderType === 'agent') {
        clearRemoteTyping()
        clearAssistantTurn() // the persisted reply replaces the live trace/stream
        onAgentActivity?.() // an agent is clearly here right now
      } else if (evt.kind === 'message') {
        refreshLinkedTicket([evt.message])
      } else if (evt.kind === 'typing' && evt.side === 'agent') {
        onRemoteTyping()
        onAgentActivity?.()
      } else if (evt.kind === 'assistant_activity') {
        onAssistantActivity(evt.status)
      } else if (evt.kind === 'assistant_delta') {
        onAssistantDelta(evt.text)
      }
    },
    onCatchUp: () => void refreshMessages(),
  })

  // A browser can throttle or drop a hidden frame's live stream, so a reply
  // that arrives while the host hides the frame may never reach it. When the
  // host shows the frame again, read the thread again to catch up.
  const hostShown = useHostShown()
  const wasShownRef = useRef(hostShown)
  useEffect(() => {
    const shownAgain = hostShown && !wasShownRef.current
    wasShownRef.current = hostShown
    if (shownAgain) void refreshMessages()
  }, [hostShown, refreshMessages])

  // Ephemeral turn state is component-local (not keyed by resetKey); drop it when
  // switching threads so it can't bleed across conversations.
  useEffect(() => clearAssistantTurn, [conversationId, clearAssistantTurn])

  // A rating is only taken on a closed conversation. When the server refuses
  // one because the thread was reopened before the live update arrived, show
  // it as open so the rating prompt goes away instead of erroring.
  const markReopened = useCallback(() => {
    if (!conversationId) return
    // An older thread read can still report the opposite status.
    streamEventCountRef.current++
    queryClient.setQueryData(
      conversationKeys.visitorThread(conversationId),
      (prev: VisitorThreadCache | undefined) => (prev ? { ...prev, status: 'open' } : prev)
    )
  }, [conversationId, queryClient])

  // A star click records the rating immediately (so it's never lost), then the
  // surface offers an optional comment as a follow-up.
  const submitRating = useCallback(
    (rating: number) => {
      if (!conversationId) return
      const gen = ++csatSubmitGenRef.current
      const write = { conversationId, pending: true }
      ratingWriteRef.current = write
      const setRating = (value: number | null) =>
        queryClient.setQueryData(
          conversationKeys.visitorThread(conversationId),
          (prev: VisitorThreadCache | undefined) => (prev ? { ...prev, csatRating: value } : prev)
        )
      const rollBack = () => {
        // Roll back so the stars reappear for a retry — unless a later CSAT
        // submit (e.g. the comment) already superseded this request.
        if (csatSubmitGenRef.current === gen) {
          setRating(null)
          setCsatJustRated(false)
        }
      }
      setRating(rating)
      setCsatJustRated(true)
      void rpc
        .submitCsat({
          data: { conversationId, rating },
          headers: getAuthHeaders(),
        })
        .then((result) => {
          if (result.ok) return
          // Refused: the conversation is open again (a reopen raced the
          // click). Drop the optimistic rating and put the prompt away.
          rollBack()
          markReopened()
        })
        .catch(rollBack)
        .finally(() => {
          write.pending = false
        })
    },
    [conversationId, getAuthHeaders, queryClient, markReopened]
  )

  // Optional follow-up: attach a comment to the rating already on file.
  const submitComment = useCallback(() => {
    if (!conversationId || csatRating == null) return
    csatSubmitGenRef.current++ // supersede any in-flight rating-submit rollback
    setCsatCommentDone(true)
    const trimmed = csatComment.trim()
    void rpc
      .submitCsat({
        data: { conversationId, rating: csatRating, comment: trimmed || undefined },
        headers: getAuthHeaders(),
      })
      .then((result) => {
        // Refused because the conversation is open again: nothing to retry.
        if (!result.ok) markReopened()
      })
      .catch(() => setCsatCommentDone(false)) // reopen the box for a retry on failure
  }, [conversationId, csatRating, csatComment, getAuthHeaders, markReopened])

  // Phase C conversational block layer: a structured reply (button tap /
  // collect submit / CSAT rating) rides the SAME send path as an ordinary
  // message, plus the `blockReply` correlation (server-derived echo — this
  // module's `content` is only a defense-in-depth fallback for the never-an-
  // error degrade path). Optimistic tap-disable via `submittingBlockId`;
  // the SSE echo (or refetch) is what actually flips the block's derived
  // state to 'chosen', collapsing the affordance — no local "chosen" flag.
  const sendBlockReply = useCallback(
    async (blockReply: BlockReplyMetadata, displayText: string): Promise<CsatRateOutcome> => {
      if (!conversationId || submittingBlockId) return 'failed'
      setSubmittingBlockId(blockReply.inReplyToMessageId)
      try {
        const res = await rpc.sendConversationMessage({
          data: { conversationId, content: displayText, blockReply },
          headers: getAuthHeaders(),
        })
        if ('ok' in res) {
          // A rating tapped while the conversation is open: nothing was
          // stored, so the block stays answerable once it is closed.
          markReopened()
          return 'refused'
        }
        streamEventCountRef.current++
        queryClient.setQueryData(
          conversationKeys.visitorThread(conversationId),
          (prev: VisitorThreadCache | undefined) => appendSentVisitorMessage(prev, res)
        )
        sendThrottle.clear()
        const saved = res.message.blockReply
        return saved?.kind === 'csat' ? { rating: saved.rating } : 'recorded'
      } catch (error) {
        // A deleted answer consumed the tap. Don't resurrect it or
        // keep offering a retry that can never succeed.
        if (
          blockReply.kind === 'csat' &&
          error instanceof Error &&
          'code' in error &&
          error.code === 'MESSAGE_NOT_FOUND'
        ) {
          streamEventCountRef.current++
          queryClient.setQueryData(
            conversationKeys.visitorThread(conversationId),
            (prev: VisitorThreadCache | undefined) =>
              markSurveyAnswered(prev, blockReply.inReplyToMessageId)
          )
          return 'removed'
        }
        // Leave it tappable again for a retry.
        sendThrottle.noteFailure(error)
        return 'failed'
      } finally {
        setSubmittingBlockId(null)
      }
    },
    [conversationId, submittingBlockId, getAuthHeaders, queryClient, sendThrottle, markReopened]
  )

  const handleButtonTap = useCallback(
    (messageId: string, buttonKey: string, label: string) => {
      void sendBlockReply({ kind: 'buttons', inReplyToMessageId: messageId, buttonKey }, label)
    },
    [sendBlockReply]
  )
  const handleCollectSubmit = useCallback(
    (messageId: string, value: string, displayText: string) => {
      void sendBlockReply({ kind: 'collect', inReplyToMessageId: messageId, value }, displayText)
    },
    [sendBlockReply]
  )
  const handleCsatRate = useCallback(
    (messageId: string, rating: number) =>
      sendBlockReply(
        { kind: 'csat', inReplyToMessageId: messageId, rating },
        CSAT_FACES[rating - 1]
      ),
    [sendBlockReply]
  )
  // The optional comment (amendment 1: "updates the same record best-effort
  // after the fact; it never parks the run") is NOT a second structured
  // reply — the rating tap already consumed this block's one-time
  // correlation, so a second blockReply targeting it would degrade to plain
  // text. It rides the existing direct recordCsat RPC instead (the same one
  // the post-conversation star prompt below uses) — amendment 1's "CSAT
  // writes through recordCsat, latest-wins" is exactly this reuse.
  const handleCsatComment = useCallback(
    async (rating: number, comment: string): Promise<CsatSubmitOutcome> => {
      if (!conversationId) return 'failed'
      try {
        const result = await rpc.submitCsat({
          data: { conversationId, rating, comment: comment || undefined },
          headers: getAuthHeaders(),
        })
        if (result.ok) return 'recorded'
        markReopened()
        return 'refused'
      } catch {
        return 'failed'
      }
    },
    [conversationId, getAuthHeaders, markReopened]
  )

  // A workflow `request_csat` block message already IS the CSAT ask for this
  // thread — in every state: pending is the live ask, chosen means a rating
  // is already on file, and even a superseded-unanswered one shouldn't stack
  // a second ask underneath it (the visitor already saw one). The legacy
  // end-of-thread prompt below predates the Phase C block layer and would
  // otherwise double-ask whenever a workflow also wires up request_csat.
  const hasCsatBlock = useMemo(() => hasCsatBlockMessage(messages), [messages])

  // Prompt for a rating once the conversation is closed and not yet rated —
  // suppressed whenever a request_csat block already asked (see above).
  const showCsatPrompt =
    viewerRole === 'owner' &&
    !!conversationId &&
    conversationStatus === 'closed' &&
    csatRating == null &&
    messages.length > 0 &&
    !hasCsatBlock

  // Help-center deflection: as the visitor types their first message (before a
  // conversation exists), suggest relevant articles so they can self-serve.
  const [helpResults, setHelpResults] = useState(NO_HELP_RESULTS)
  const helpSearchFn = helpSearch?.search
  const composerDraft = composer.draft
  const clearComposer = composer.clear
  useEffect(() => {
    setHelpResults(NO_HELP_RESULTS)
  }, [helpSearchFn, sessionVersion])
  useEffect(() => {
    if (!helpSearchFn || conversationId || messages.length > 0) {
      setHelpResults(NO_HELP_RESULTS)
      return
    }
    // Search once the text has rested for 300ms. Each change to the text
    // drops the pending search and aborts one in flight.
    let text: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    const searchText = () => {
      const next = composerDraft.get().text
      if (next === text) return
      text = next
      clearTimeout(timer)
      controller?.abort()
      const q = next.trim()
      if (q.length < 3) {
        setHelpResults(NO_HELP_RESULTS)
        return
      }
      const current = new AbortController()
      controller = current
      timer = setTimeout(async () => {
        try {
          setHelpResults(await helpSearchFn(q, current.signal))
        } catch {
          /* aborted or failed: leave suggestions as-is */
        }
      }, 300)
    }
    searchText()
    const unsubscribe = composerDraft.subscribe(searchText)
    return () => {
      unsubscribe()
      clearTimeout(timer)
      controller?.abort()
    }
  }, [composerDraft, helpSearchFn, conversationId, messages.length])

  // The newest visitor message is "Seen" once the agent's read watermark
  // reaches it.
  const lastVisitorMessage = [...messages].reverse().find((m) => m.senderType === 'visitor')
  const lastVisitorSeen =
    !!agentReadAt &&
    !!lastVisitorMessage &&
    new Date(agentReadAt).getTime() >= new Date(lastVisitorMessage.createdAt).getTime()

  // Availability shown to the visitor: a live agent always counts as online;
  // when office hours are configured, the schedule also marks us available.
  const available = conversationAvailable(presence.agentsOnline, presence.withinOfficeHours)

  // Show the offline hint when the team is away. When we can email a reply, only
  // echo the admin's message if one is set; when we can't, always show the
  // neutral "we'll reply here" note instead of a false email promise. With the
  // assistant fronting the conversation there is no "away" — it is always
  // available, so the hint is suppressed entirely; availability only becomes
  // relevant again when the assistant hands off to a human (future). Withheld
  // during the initial load: assistant/email-reply state is unknown until the
  // thread arrives, and a hint that shows then vanishes reads as a glitch.
  const showOfflineHint =
    !loading &&
    !loadFailed &&
    !assistant &&
    !available &&
    (canEmailReply ? Boolean(offlineMessage) : true)

  // Phase C conversational block layer: every block's derived state, computed
  // ONCE per [messages, conversationStatus] change and threaded into rows,
  // the composer lock, and the collectReply auto-correlate-on-send below —
  // rather than each of those independently re-scanning `messages` (see
  // conversation-rows.ts's computeBlockStates doc).
  const blockStates = useMemo(
    () => computeBlockStates(messages, conversationStatus === 'closed'),
    [messages, conversationStatus]
  )

  // Flatten the thread into virtualized rows. anchorTo:'end' + followOnAppend
  // keep the view pinned to the newest message and stick to the bottom as
  // messages stream in; getItemKey (message id) lets the virtualizer hold the
  // viewport when older history is prepended.
  const hasGreeting = !hasMoreOlder && !!welcomeMessage
  const showEmpty = !loading && !loadFailed && messages.length === 0 && !welcomeMessage
  const rows = useMemo(
    () =>
      buildConversationRows({
        messages,
        hasMoreOlder,
        hasGreeting,
        showEmpty,
        showSeen: lastVisitorSeen && !remoteTyping,
        showTyping: remoteTyping,
        assistantActivity,
        assistantStream,
        // Only while closed: a reopen (agent reply / new visitor message) must
        // drop the rating prompt, the comment follow-up, and the thanks notice.
        // Also suppressed whenever a request_csat block already asked (CF2) —
        // the legacy footer's own "thanks" would otherwise double up with the
        // block's.
        showCsat:
          conversationStatus === 'closed' &&
          !hasCsatBlock &&
          (showCsatPrompt || csatRating != null),
        conversationStatus,
        blockStates,
      }),
    [
      messages,
      hasMoreOlder,
      hasGreeting,
      showEmpty,
      lastVisitorSeen,
      remoteTyping,
      assistantActivity,
      assistantStream,
      showCsatPrompt,
      csatRating,
      hasCsatBlock,
      conversationStatus,
      blockStates,
    ]
  )

  // Composer lock (contract §"Interrupt matrix"): a pending buttons/csat
  // block with typing disallowed disables the composer in place; restored
  // automatically the instant the pending block resolves (no client memory —
  // re-derived from `messages` on every render, same as `rows`).
  const composerLock = useMemo(
    () =>
      viewerRole === 'participant'
        ? { disabled: false, lockedBy: null }
        : deriveComposerLock(messages, conversationStatus, blockStates),
    [messages, conversationStatus, blockStates, viewerRole]
  )
  const composerLockHint =
    composerLock.lockedBy === 'buttons'
      ? intl.formatMessage({
          id: 'widget.messenger.composer.lockedButtons',
          defaultMessage: 'Choose an option above',
        })
      : composerLock.lockedBy === 'csat'
        ? intl.formatMessage({
            id: 'widget.messenger.composer.lockedCsat',
            defaultMessage: 'Rate your conversation above',
          })
        : null

  const virtualizer = useThreadVirtualizer({
    rows,
    scrollRef: scrollViewportRef,
    estimateSize: 64,
    loading,
  })

  // Clear unread on the visitor side once an agent reply newer than the
  // visitor's watermark is on screen. The visitor's own sends and system events
  // never trigger a write. A read changes the unread counts on the lists and
  // badges outside this thread, so they refetch. While the host hides the
  // frame nothing is read; showing it again reads the newest reply.
  const onVisitorRead = useCallback(() => refreshVisitorUnreadCounts(queryClient), [queryClient])
  useMarkReadOnIncoming({
    conversationId,
    messages,
    whenLastFrom: 'agent',
    readThrough: visitorReadAt,
    getHeaders: getAuthHeaders,
    onMarked: onVisitorRead,
  })

  // A missing id creates a conversation. Keep the draft editable until
  // the read tells us which thread a reply belongs to.
  const resolvingThread = conversationTarget !== 'new' && (readPending || loadFailed)

  const send = useCallback(async () => {
    const { text: typed, doc } = composerDraft.get()
    const text = typed.trim()
    const hasAttachments = pendingAttachments.length > 0
    // Sendable when there's typed text, an inline embed, or a tray attachment.
    if (
      (!text && !docHasContentNode(doc) && !hasAttachments) ||
      sending ||
      resolvingThread ||
      uploading ||
      composerLock.disabled
    ) {
      return
    }
    setSending(true)

    const ready = await ensureSession()
    if (!ready) {
      // Leave the composer content intact so a failed send doesn't discard it.
      setSending(false)
      return
    }
    try {
      // A pending `collectReply` block has no dedicated affordance of its
      // own (unlike buttons/collect/csat) — the always-enabled composer IS
      // its UI. Attach the block's own correlation so this ordinary-looking
      // send resumes the parked run instead of interrupting it (event-
      // trigger.ts only resumes when `blockReply.inReplyToMessageId` matches
      // the run's InputWaitCursor). Every other pending kind either has its
      // own affordance (buttons/collect/csat) or leaves nothing pending, so
      // this is the one case the plain composer path needs to know about.
      const pendingCollectReply = derivePendingBlock(messages, conversationStatus, blockStates)
      const blockReply =
        pendingCollectReply?.block.kind === 'collectReply' && text
          ? ({
              kind: 'collectReply',
              inReplyToMessageId: pendingCollectReply.messageId,
              value: text,
            } as const)
          : undefined
      const res = await rpc.sendConversationMessage({
        data: {
          conversationId: conversationId ?? undefined,
          content: text,
          // Embeds ride along as the (server-sanitized) TipTap doc; images go as
          // attachments (the tray) — matching admin.
          contentJson: doc,
          attachments: hasAttachments ? pendingAttachments : undefined,
          blockReply,
          // A new conversation records the language this surface speaks.
          locale: conversationId ? undefined : intl.locale,
        },
        headers: getAuthHeaders(),
      })
      // Only a rating can be refused this way, and the composer never sends one.
      if ('ok' in res) throw new Error('The message was not sent')
      // Clear the composer only on success — the resetSignal bump empties the editor.
      clearComposer()
      clearAttachments()
      sendThrottle.clear()
      setClosedRefusal(false)
      const isNewConversation = !conversationId
      const newId = res.conversation.id as ConversationId
      // A completed send belongs to the thread it started on. A first
      // send can also race a session reload that has already adopted its id.
      const activeId = ticketThread.current?.conversationId ?? null
      if (activeId !== conversationId && activeId !== newId) return
      createdConversationIdRef.current = newId
      if (activeId !== newId) ticketThread.current = { conversationId: newId }
      setConversationId(newId)
      // The reducer initializes the cache on a first send, dedupes the append,
      // and adopts the server's status so a reply that reopens a closed thread
      // clears the "closed / reply to reopen" hint (and its CSAT prompt).
      streamEventCountRef.current++
      queryClient.setQueryData(
        conversationKeys.visitorThread(newId),
        (prev: VisitorThreadCache | undefined) => appendSentVisitorMessage(prev, res)
      )
      if (isNewConversation) {
        onConversationStarted?.(newId)
      }
    } catch (error) {
      // Leave the composer content intact for a retry.
      sendThrottle.noteFailure(error)
      if (conversationId && isClosedConversationRefusal(error)) {
        // An older thread read can still report the opposite status.
        streamEventCountRef.current++
        // Replies to closed conversations are refused here: show the thread
        // as closed, with the notice that says to start a new one.
        setReopensOnReply(false)
        setClosedRefusal(true)
        queryClient.setQueryData(
          conversationKeys.visitorThread(conversationId),
          (prev: VisitorThreadCache | undefined) => (prev ? { ...prev, status: 'closed' } : prev)
        )
      }
    } finally {
      setSending(false)
    }
  }, [
    composerDraft,
    resolvingThread,
    clearComposer,
    sending,
    conversationId,
    ensureSession,
    pendingAttachments,
    uploading,
    clearAttachments,
    getAuthHeaders,
    onConversationStarted,
    queryClient,
    messages,
    conversationStatus,
    blockStates,
    composerLock.disabled,
    sendThrottle,
    intl,
  ])

  // Enter-to-send routes through the editor's keymap, whose closure is baked in
  // at editor creation and never refreshed (TipTap doesn't rebuild extensions on
  // setOptions). Passing `send` directly would freeze its first-render closure —
  // empty composer text — so Enter would no-op forever. Read the latest `send`
  // through a ref refreshed each render, same pattern as the agent thread.
  const sendRef = useRef(send)
  sendRef.current = send
  const onComposerSubmit = useCallback(() => void sendRef.current(), [])

  const renderRow = (row: ConversationRow) => {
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
              {loadingOlder ? (
                <FormattedMessage id="widget.messenger.loadingOlder" defaultMessage="Loading…" />
              ) : (
                <FormattedMessage
                  id="widget.messenger.loadOlder"
                  defaultMessage="Load earlier messages"
                />
              )}
            </button>
          </div>
        )
      case 'greeting':
        // The assistant fronts the greeting when enabled; the team name
        // otherwise. Identity only — replies still come from the team.
        return (
          <VisitorMessageBubble
            side="peer"
            authorName={assistant?.name ?? teamName ?? undefined}
            isAssistant={!!assistant}
            content={personalizeMessage(shownGreeting(welcomeMessage, intl) ?? '', firstName)}
            embedOpenMode={embedOpenMode}
          />
        )
      case 'message': {
        const m = row.message
        // A customer-side message is the viewer's own unless another customer
        // on a shared ticket wrote it (then it reads as theirs, with a name).
        const isVisitor =
          m.senderType === 'visitor' &&
          (!viewerPrincipalId || !m.author || m.author.principalId === viewerPrincipalId)
        const otherCustomer = m.senderType === 'visitor' && !isVisitor
        const block = m.block
        // "Show expected reply time" is a quiet system-style caption, never a
        // chat bubble — localized client-side from `block.status` (the
        // stored `content` is only the English transcript/email fallback).
        if (block?.kind === 'replyTime') {
          return (
            <BlockReplyTimeCaption
              status={block.status}
              replyTime={block.replyTime}
              liveReplyTime={replyTime}
            />
          )
        }
        const bubble = (
          <VisitorMessageBubble
            side={isVisitor ? 'self' : 'peer'}
            authorName={
              isVisitor
                ? undefined
                : otherCustomer
                  ? (m.author?.displayName ?? undefined)
                  : (m.author?.displayName ?? teamName ?? undefined)
            }
            isAssistant={m.isAssistant}
            content={m.content}
            contentJson={m.contentJson}
            viaEmail={m.viaEmail}
            attachments={m.attachments}
            messageId={m.id}
            sentAt={m.createdAt}
            compact={compact}
            citations={m.citations}
            time={formatDate(m.createdAt, TIME_LABEL)}
            editedLabel={
              m.editedAt
                ? intl.formatMessage({ id: 'widget.messenger.edited', defaultMessage: '(edited)' })
                : undefined
            }
            linkPreviews={linkPreviews}
            getAuthHeaders={getAuthHeaders}
            embedOpenMode={embedOpenMode}
          />
        )
        // The requester's structured steps (forms, buttons, ratings) are
        // theirs to answer: someone the ticket was shared with reads them only.
        if (viewerRole === 'participant') return bubble
        // A send_ticket_form block's card rides below the intro bubble — a
        // SEND kind with no blockState, so it renders ahead of the
        // interactive-affordance gate below.
        if (block?.kind === 'ticketForm') {
          return (
            <div className="flex flex-col items-start">
              {bubble}
              <Suspense fallback={<BlockTicketFormLoading />}>
                <LazyBlockTicketForm
                  getAuthHeaders={getAuthHeaders}
                  askEmail={ticketFormAsksEmail}
                  onEmailSubmitted={(email) => {
                    // The thread now has the visitor's email: later forms
                    // stop asking for it, so it is reported only once.
                    setTicketFormAsksEmail(false)
                    onEmailSubmitted?.(email)
                  }}
                />
              </Suspense>
            </div>
          )
        }
        // `message` blocks (and every non-block message) are just the free
        // assistant bubble above — no affordance. Interactive kinds render
        // their affordance below it, gated by the pure-derived `blockState`.
        if (!block || row.blockState === undefined) return bubble
        const submitting = submittingBlockId === (m.id as unknown as string)
        return (
          <div className="flex flex-col items-start">
            {bubble}
            {block.kind === 'buttons' && (
              <BlockButtonsRow
                block={block}
                state={row.blockState}
                submitting={submitting}
                onTap={(buttonKey, label) =>
                  handleButtonTap(m.id as unknown as string, buttonKey, label)
                }
              />
            )}
            {(block.kind === 'collect' || block.kind === 'collectReply') && (
              <BlockCollectField
                block={block}
                state={row.blockState}
                submitting={submitting}
                onSubmit={(value, displayText) =>
                  handleCollectSubmit(m.id as unknown as string, value, displayText)
                }
              />
            )}
            {block.kind === 'csat' && !m.surveyAnswered && (
              <BlockCsatRow
                block={block}
                state={row.blockState}
                submitting={submitting}
                closed={conversationStatus === 'closed'}
                onRate={(rating) => handleCsatRate(m.id as unknown as string, rating)}
                onComment={(rating, comment) => handleCsatComment(rating, comment)}
              />
            )}
          </div>
        )
      }
      case 'system': {
        // Localized from the structured event by the shared notice (the stored
        // English content is only the legacy/unknown-kind fallback).
        return <SystemEventNotice event={row.message.systemEvent} fallback={row.message.content} />
      }
      case 'empty':
        return (
          <div className="flex flex-col items-center justify-center text-center py-8 px-4">
            <ChatBubbleLeftRightIcon className="w-8 h-8 text-muted-foreground/30 mb-2" />
            <p className="text-sm font-medium text-muted-foreground/70">
              <FormattedMessage
                id="widget.messenger.startPrompt"
                defaultMessage="Send us a message and we'll get back to you."
              />
            </p>
          </div>
        )
      case 'seen':
        return (
          <p className="text-end text-xs text-muted-foreground/50 pe-1">
            <FormattedMessage id="widget.messenger.seen" defaultMessage="Seen" />
          </p>
        )
      case 'typing':
        // Dots-only bubble, matching the messenger bubble language.
        return (
          <div className="flex">
            <div className="rounded-2xl bg-muted px-4 py-3">
              <TypingDots />
            </div>
          </div>
        )
      case 'assistant-activity':
        // Quackback AI's live working trace (thinking → searching the knowledge base).
        return <AssistantWorkingTrace status={row.status} />
      case 'assistant-stream':
        // Quackback AI's answer as it streams, before the persisted message lands.
        return <AssistantStreamingBubble text={row.text} />

      case 'csat':
        return (
          <div className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5 text-center">
            {csatRating == null ? (
              // Step 1: rate. A click records the rating right away.
              <>
                <p className="mb-1.5 text-xs text-muted-foreground">
                  <FormattedMessage
                    id="widget.messenger.csat.prompt"
                    defaultMessage="How was your conversation?"
                  />
                </p>
                {/* The same faces and words as the rating emails and page. */}
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="widget.ratingFeedback.tap"
                    defaultMessage="Choose a face to submit your rating."
                  />
                </p>
                <CsatFacePicker onPick={submitRating} />
              </>
            ) : csatJustRated && !csatCommentDone ? (
              // Step 2: rating recorded — offer an optional comment.
              <div className="flex flex-col gap-2">
                <p className="text-xs text-muted-foreground">
                  <span className="mb-1 block font-medium">
                    <span aria-hidden="true" className="me-1 text-lg">
                      {CSAT_FACES[csatRating - 1]}
                    </span>
                    {intl.formatMessage(CSAT_RATING_MESSAGES[csatRating - 1]!)}
                  </span>
                  <FormattedMessage
                    id="widget.messenger.csat.commentPrompt"
                    defaultMessage="Thanks! Anything we could improve?"
                  />
                </p>
                <textarea
                  value={csatComment}
                  onChange={(e) => setCsatComment(e.target.value)}
                  rows={2}
                  maxLength={2000}
                  // The visible prompt <p> above already labels this section, so
                  // name the field by its own purpose to avoid a double announce.
                  aria-label={intl.formatMessage({
                    id: 'widget.messenger.csat.commentPlaceholder',
                    defaultMessage: 'Add a comment (optional)',
                  })}
                  placeholder={intl.formatMessage({
                    id: 'widget.messenger.csat.commentPlaceholder',
                    defaultMessage: 'Add a comment (optional)',
                  })}
                  dir="auto"
                  className="typed-field w-full resize-none rounded-md border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring/20"
                />
                <button
                  type="button"
                  onClick={submitComment}
                  className="self-center rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <FormattedMessage
                    id="widget.messenger.csat.send"
                    defaultMessage="Send feedback"
                  />
                </button>
                {!csatComment.trim() && (
                  <button
                    type="button"
                    className="self-center text-xs text-muted-foreground hover:underline"
                    onClick={() => setCsatCommentDone(true)}
                  >
                    <FormattedMessage id="widget.ratingFeedback.done" defaultMessage="Done" />
                  </button>
                )}
              </div>
            ) : (
              // Final state: commented, or a returning already-rated visitor.
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="widget.messenger.csat.thanks"
                  defaultMessage="Thanks for your feedback!"
                />
              </p>
            )}
          </div>
        )
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header: with the assistant enabled the thread is always fronted by its
          identity — the AI is always available, so no availability promise is
          made at any point (matching the AI-first messenger model). Without an
          assistant, the team header shows who replies and when. */}
      {showHeader && assistant ? (
        <div className="flex items-center gap-2.5 px-4 py-2 border-b border-border/40 shrink-0">
          <Avatar src={assistant.avatarUrl} name={assistant.name} className="size-7 text-xs" />
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-tight text-foreground">{assistant.name}</p>
            <p className="text-[11px] leading-tight text-muted-foreground">
              <FormattedMessage
                id="widget.messenger.assistant.teamAlso"
                defaultMessage="The team can also help"
              />
            </p>
          </div>
        </div>
      ) : showHeader ? (
        <div className="flex items-center px-4 py-2 border-b border-border/40 shrink-0">
          <ConversationTeamHeader
            team={team}
            teamName={teamName}
            available={available}
            replyTime={replyTime}
            canReplyByEmail={canEmailReply}
            nextOpenAt={presence.nextOpenAt}
            ringClassName="ring-card"
          />
        </div>
      ) : null}

      {/* The pair's ticket header (converged Messages): stage chip + tracker +
          watch bell + collapsed details. Only when a linked ticket exists —
          plain chats render nothing here. */}
      {linkedTicket && (
        <TicketHeaderCard
          ticket={linkedTicket}
          getAuthHeaders={getAuthHeaders}
          // Leaving a ticket shared with the viewer reloads the thread, which
          // is then no longer theirs. As a fresh load it blocks sending until
          // it settles, and offers a retry if it fails.
          onLeft={() => setAttempt((value) => value + 1)}
        />
      )}

      <div className="relative flex-1 min-h-0">
        {/* Every attachment in the loaded thread, in message order — lets a
            card's click open the viewer on the whole conversation, not just
            its own message. Visitor-facing, so internal notes are never
            included (they should never reach this DTO in the first place;
            this is belt-and-suspenders). */}
        <ConversationGalleryContext.Provider value={gallery}>
          <ThreadViewport
            virtualizer={virtualizer}
            rows={rows}
            renderRow={renderRow}
            viewportRef={scrollViewportRef}
            scrollBarClassName="w-1.5"
            className="h-full"
            rowClassName="px-3 py-1.5"
          />
        </ConversationGalleryContext.Provider>

        {/* First load: the viewport has no rows yet (the greeting/empty row
            is withheld until we know which thread this is), so bubble-shaped
            placeholders sit where the newest messages will land. Overlaid,
            not swapped, so the virtualizer's viewport ref stays mounted and
            its end-anchoring measures the real element. */}
        {loading && messages.length === 0 && (
          <div className="pointer-events-none absolute inset-0 bg-background">
            <ConversationThreadSkeleton
              variant={conversationTarget === 'new' ? 'greeting' : 'thread'}
            />
          </div>
        )}

        {/* Jump to latest — shown only when the visitor has scrolled up to read
            history (followOnAppend keeps the view pinned when already at end). */}
        {!virtualizer.isAtEnd() && (
          <button
            type="button"
            onClick={() => virtualizer.scrollToEnd({ behavior: 'smooth' })}
            aria-label={intl.formatMessage({
              id: 'widget.messenger.jumpToLatest',
              defaultMessage: 'Jump to latest',
            })}
            className="absolute bottom-2 end-2 z-10 flex items-center justify-center size-8 rounded-full border border-border bg-card text-muted-foreground shadow-md hover:bg-muted hover:text-foreground transition-colors"
          >
            <ChevronDownIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Help-center deflection: suggested articles as the visitor types. */}
      {helpResults.length > 0 && (
        <div className="px-3 pb-1">
          <p className="px-1 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground/60">
            <FormattedMessage
              id="widget.messenger.suggestedArticles"
              defaultMessage="Suggested articles"
            />
          </p>
          <div className="flex flex-col gap-1">
            {helpResults.map((a) => (
              <button
                key={a.slug}
                type="button"
                onClick={() => helpSearch?.onSelect(a.slug)}
                className="flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5 text-start text-xs hover:bg-muted/40 transition-colors"
              >
                <BookOpenIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{a.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Offline hint (see showOfflineHint): echo the admin's email-promising
          message only when a reply can actually reach them; otherwise a neutral
          "reply here" note. */}
      {showOfflineHint && (
        <div className="px-4 pt-2 text-center text-[11px] text-muted-foreground/70">
          <p>
            {canEmailReply ? (
              offlineMessage
            ) : (
              <FormattedMessage
                id="widget.messenger.offline.noEmail"
                defaultMessage="We're away right now. Leave a message and we'll reply here when we're back."
              />
            )}
          </p>
          {/* The built-in team header already says when the team is back. */}
          {!showHeader && hasBackAtTime(presence.nextOpenAt) && (
            <p className="mt-0.5">
              <FormattedMessage
                id="widget.messenger.offline.backAt"
                defaultMessage="Back {when}"
                values={{ when: <BackAtTime at={presence.nextOpenAt} /> }}
              />
            </p>
          )}
        </div>
      )}

      {loadFailed && (
        <div role="alert" className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
          <FormattedMessage
            id="widget.postDetail.error.somethingWrong"
            defaultMessage="Something went wrong"
          />
          <button
            type="button"
            className="underline"
            onClick={() => setAttempt((value) => value + 1)}
          >
            <FormattedMessage id="widget.tickets.blockCard.retry" defaultMessage="Try again" />
          </button>
        </div>
      )}

      {/* Composer is always available. A closed thread reopens on the next send
          unless the workspace prevents replies to closed conversations (a
          rating or button tap still goes through), so we keep the composer and
          only say what a reply will do. */}
      {conversationStatus === 'closed' && (
        <div
          className="flex items-center gap-2 px-3 pt-2"
          role={closedRefusal ? 'alert' : 'status'}
        >
          <span className="h-px flex-1 bg-border/50" />
          <span
            className={cn(
              'text-center text-[11px]',
              closedRefusal ? 'font-medium text-foreground' : 'text-muted-foreground'
            )}
          >
            {reopensOnReply ? (
              <FormattedMessage
                id="widget.messenger.closedReopen"
                defaultMessage="This conversation was closed. Reply to reopen it."
              />
            ) : (
              <FormattedMessage
                id="widget.messenger.closedStartNew"
                defaultMessage="This conversation is closed. Start a new one to message us."
              />
            )}
          </span>
          <span className="h-px flex-1 bg-border/50" />
        </div>
      )}
      {sendThrottle.active && (
        <p className="px-4 pt-2 text-center text-[11px] text-muted-foreground" role="status">
          <FormattedMessage
            id="widget.messenger.sendTooFast"
            defaultMessage="You're sending messages too quickly. Wait a moment, then try again."
          />
        </p>
      )}
      <div className="border-t border-border/40 p-2 shrink-0">
        {/* Composer: a rich editor on top (the / menu inserts code blocks etc.,
              and post links become embed cards), actions (attach / send) on the
              row below. Enter sends; Shift+Enter or Alt+Enter inserts a newline and the
              editor auto-grows to fit (capped, then scrolls). Images stay
              tray-only here (paste/drop routes to the tray below, same as the
              attach button) — the editor itself gets no onImageUpload, so it
              never inlines an image. Emoji insertion is the editor's own `:`
              trigger; RichTextEditor exposes no imperative ref to drive an
              external picker button. The editor is lazy-loaded (defers the
              lowlight syntax-highlighting bundle) behind a quiet placeholder. */}
        <div
          className="rounded-2xl border border-border bg-background px-3 py-2.5 shadow-sm transition-shadow focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-ring/25"
          onPaste={handleComposerPaste}
          onDrop={handleComposerDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              // Attach via the shared tray, same as admin.
              const files = e.target.files
              if (files && files.length > 0) void addFiles(files)
              e.target.value = ''
            }}
          />
          <ScrollArea
            className="[&_[data-slot=scroll-area-viewport]]:max-h-32"
            scrollBarClassName="w-1.5"
          >
            {composerLock.disabled ? (
              // Disabled-in-place, same slot/min-height as the editor and its
              // own Suspense fallback below — zero layout shift switching
              // between the two, and this re-derives every render (no client
              // memory), so it's restored automatically the instant the
              // pending block resolves.
              <div
                role="status"
                className="min-h-[1.5rem] select-none py-1 text-sm text-muted-foreground/50"
              >
                {composerLockHint}
              </div>
            ) : (
              <Suspense
                fallback={
                  <div
                    aria-hidden="true"
                    className="min-h-[1.5rem] select-none py-1 text-sm text-muted-foreground/50"
                  >
                    {composerPlaceholder}
                  </div>
                }
              >
                <LazyRichTextEditor
                  // Remounts the editor to clear it after a send (no imperative
                  // ref exists to call clearContent()) — resetSignal starts at 0
                  // and increments on every successful send, at which point we
                  // DO want focus back so the visitor can keep typing without
                  // re-clicking. First mount focuses only when the surface asks
                  // (a fresh "new conversation" landing).
                  key={composer.resetSignal}
                  className="written"
                  borderless
                  minHeight="1.5rem"
                  disabled={sending}
                  placeholder={composerPlaceholder}
                  ariaLabel={composerPlaceholder}
                  features={VISITOR_CONVERSATION_FEATURES}
                  autofocus={composer.resetSignal > 0 || autofocusComposer ? 'end' : false}
                  value={composer.resetSignal === 0 ? initialDraftDoc : undefined}
                  onDocumentChange={handleEditorChange}
                  onSubmit={onComposerSubmit}
                />
              </Suspense>
            )}
          </ScrollArea>
          <ComposerAttachmentTray
            items={attachmentItems}
            onRemove={removeAttachment}
            onRetry={retryAttachment}
          />
          {/* Live link unfurl while composing (Slack-style), gated by the flag. */}
          {linkPreviews && (
            <ComposerLinkPreviews draft={composerDraft} getAuthHeaders={getAuthHeaders} />
          )}
          <div className="flex items-center gap-0.5 pt-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={composerLock.disabled}
              className="shrink-0 flex items-center justify-center size-8 rounded-md text-muted-foreground hover:bg-muted disabled:opacity-40 transition-colors"
              aria-label={intl.formatMessage({
                id: 'widget.messenger.attach',
                defaultMessage: 'Attach files',
              })}
            >
              <PaperClipIcon className="w-5 h-5" />
            </button>
            <div className="flex-1" />
            <ComposerSendButton
              draft={composerDraft}
              hasAttachments={pendingAttachments.length > 0}
              busy={sending || resolvingThread || uploading || composerLock.disabled}
              onSend={() => void send()}
              label={intl.formatMessage({
                id: 'widget.messenger.send',
                defaultMessage: 'Send',
              })}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The send button. It follows whether the draft has anything to send on its
 * own, so typing re-renders the button (when that flips), never the thread.
 */
function ComposerSendButton({
  draft,
  hasAttachments,
  busy,
  onSend,
  label,
}: {
  draft: ComposerDocStore
  hasAttachments: boolean
  busy: boolean
  onSend: () => void
  label: string
}) {
  const empty = useComposerDocValue(draft, (d) => !d.text.trim() && !d.hasContentNode)
  return (
    <button
      type="button"
      onClick={onSend}
      disabled={(empty && !hasAttachments) || busy}
      className="shrink-0 flex items-center justify-center size-9 rounded-full bg-primary text-primary-foreground disabled:opacity-40 transition-opacity"
      aria-label={label}
    >
      <ArrowUpIcon className="w-4 h-4" />
    </button>
  )
}

/** Link previews for the draft's text, once typing pauses. */
function ComposerLinkPreviews({
  draft,
  getAuthHeaders,
}: {
  draft: ComposerDocStore
  getAuthHeaders: () => Record<string, string>
}) {
  const content = useDebouncedComposerText(draft, 500)
  return <LinkPreviews content={content} getAuthHeaders={getAuthHeaders} />
}
