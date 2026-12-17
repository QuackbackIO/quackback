import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  memo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import type { BoardPermission } from '@/lib/shared/types/boards'
import { createValueStore, useStoreValue, type ValueStore } from '@/lib/client/value-store'
import { usePillsScroll } from '@/lib/client/hooks/use-pills-scroll'
import { Squares2X2Icon, PencilIcon, ChatBubbleLeftIcon } from '@heroicons/react/24/solid'
import {
  LightBulbIcon,
  MagnifyingGlassIcon,
  XMarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline'
import { EASE, FadeInOnMount, HeightPresence, usePresence } from './widget-presence'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, FormattedMessage } from 'react-intl'
import { widgetListPublicPostsFn } from '@/lib/server/functions/widget/posts'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { WidgetVoteButton } from './widget-vote-button'
import { WidgetPostListSkeleton } from './widget-skeletons'
import {
  widgetQueryKeys,
  widgetQueryKeySameSession,
  INITIAL_SESSION_VERSION,
} from '@/lib/client/hooks/use-widget-vote'
import { getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { cn } from '@/lib/shared/utils'
import { useWidgetAuth } from './widget-auth-provider'
import { sendToHost } from '@/lib/client/widget-bridge'
import { createId, toUuid, type PostId } from '@quackback/ids'
import {
  LazyRichTextEditor,
  RichTextEditorPlaceholder,
  AttachFilesButton,
  AttachFilesField,
  lazyTray,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import { useWidgetMediaUpload, WidgetSessionError } from './use-widget-image-upload'
import { lazyWithPreload } from '@/lib/client/lazy-with-preload'
import type { JSONContent } from '@tiptap/react'
import type { EditorDocument } from '@/components/ui/rich-text-editor'
import type { TiptapContent } from '@/lib/shared/schemas/posts'
import {
  composeBodyFromPlainText,
  resolveComposeBoardId,
  shouldClearInvisibleBoardFilter,
  shouldResetComposeBoard,
  shouldReapplyComposeBoard,
  type WidgetComposeRequest,
} from './widget-compose'
import { shownName } from '@/lib/shared/greeting-name'
import type { BoardCustomField } from '@/lib/shared/db-types'
import { Written } from '@/components/shared/written'
import { useBoardFieldAnswers, WidgetBoardFields } from './widget-board-fields'
import { useListedPostTitle } from '@/lib/client/hooks/use-post-translations'
import { usePostTranslationOn } from '@/lib/client/hooks/use-root-context'
import { contentLangProps } from '@/lib/shared/i18n'

interface WidgetPost {
  id: string
  title: string
  voteCount: number
  statusId: string | null
  commentCount: number
  board?: { id: string; name: string; slug: string }
}

function toWidgetPost(post: WidgetPost): WidgetPost {
  return {
    id: post.id,
    title: post.title,
    voteCount: post.voteCount,
    statusId: post.statusId,
    commentCount: post.commentCount,
    board: post.board,
  }
}

interface StatusInfo {
  id: string
  name: string
  color: string
}

interface BoardInfo {
  id: string
  name: string
  slug: string
  /** Intake fields the board asks for with each post. */
  customFields?: BoardCustomField[]
}

export interface WidgetHomeProps {
  initialPosts: WidgetPost[]
  initialHasMore?: boolean
  statuses: StatusInfo[]
  boards: BoardInfo[]
  /**
   * Server-computed per-board submit/vote capability for the request actor,
   * keyed by board id (boardCapabilitiesForActor: each board's access tier
   * composed with the workspace anonymous switch). The submit CTA follows the
   * selected board's `canSubmit`; each feed card's vote follows its board's
   * `canVote` — instead of a workspace-wide flag that advertises actions the
   * board's tier rejects (#191).
   */
  boardPermissions?: Record<string, BoardPermission>
  defaultBoard?: string
  /** SDK `?board=` / `defaultBoard` — seed the Popular Ideas filter. */
  initialBoardSlug?: string
  /**
   * Board slugs from the current session's capability fetch. `null` while that
   * query has no data yet — do not treat the anonymous SSR fallback as final.
   */
  confirmedBoardSlugs?: string[] | null
  /** Programmatic `open({ view: 'new-post' })` — expand and prefill. */
  composeRequest?: WidgetComposeRequest | null
  /**
   * Programmatic `open({ view: 'feedback' })`: a nonce from the same counter
   * as `composeRequest.nonce`. A new value collapses the composer so the panel
   * lands on the list, unless a later compose request supersedes it.
   */
  collapseRequest?: number
  onPostSelect?: (postId: string) => void
  onPostCreated?: (post: {
    id: string
    title: string
    voteCount: number
    statusId: string | null
    board: { id: string; name: string; slug: string }
    /** Held for review: only its author sees it until the team approves it. */
    pendingReview?: boolean
  }) => void
}

interface SearchResult {
  posts: WidgetPost[]
}

// The file tray loads once an identified visitor picks a file.
const LazyWidgetOwnerAttachmentsField = lazyTray(
  () => import('./widget-owner-attachments-field'),
  'WidgetOwnerAttachmentsField'
)

// The server's refusal for a read-only board, matched by its message. Kept
// local so this file shares no module with the lazy chunks.
const isReadOnlyRefusal = (err: unknown): boolean =>
  err instanceof Error && err.message === "This board isn't taking new feedback right now."
// The refusal a blocked person gets (person-blocked.ts), matched by its code.
const isBlockedRefusal = (err: unknown): boolean =>
  err instanceof Error && (err as { code?: unknown }).code === 'BLOCKED'
// The refusal for answers that no longer fit the board's fields
// (CUSTOM_FIELDS_INVALID in post-custom-fields.ts), matched by its code.
const isFieldsRefusal = (err: unknown): boolean =>
  err instanceof Error && (err as { code?: unknown }).code === 'CUSTOM_FIELDS_INVALID'
// A private portal's refusal of a visitor it does not let in
// (portal-access-refusal.ts), matched by its code.
const isPortalAccessRefusal = (err: unknown): boolean =>
  err instanceof Error && (err as { code?: unknown }).code === 'PORTAL_ACCESS_REQUIRED'

const SIMILAR_SEARCH_CACHE_LIMIT = 40
/** Shorter titles match too much to be similar to anything, as in the portal composer. */
const SIMILAR_MIN_LENGTH = 5
let similarSearchCacheVersion = INITIAL_SESSION_VERSION
const similarSearchCache = new Map<string, SearchResult>()

function similarSearchCacheFor(sessionVersion: number) {
  if (similarSearchCacheVersion !== sessionVersion) {
    similarSearchCache.clear()
    similarSearchCacheVersion = sessionVersion
  }
  return similarSearchCache
}

function similarSearchCacheGet(sessionVersion: number, q: string): SearchResult | undefined {
  return similarSearchCacheFor(sessionVersion).get(q)
}

function similarSearchCacheSet(sessionVersion: number, q: string, result: SearchResult) {
  const cache = similarSearchCacheFor(sessionVersion)
  if (cache.has(q)) cache.delete(q)
  cache.set(q, result)
  while (cache.size > SIMILAR_SEARCH_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

// ── Shared post row used in both similar-posts and popular-ideas lists ──

const WidgetPostRow = memo(
  function WidgetPostRow({
    post,
    statusMap,
    showBoard,
    compact,
    canVote,
    votingClosed,
    noAccessReason,
    ensureSessionThen,
    onAuthRequired,
    onSelect,
    translate = false,
  }: {
    post: WidgetPost
    statusMap: Map<string, StatusInfo>
    showBoard?: boolean
    compact?: boolean
    canVote: boolean
    /** The row's board is read-only: votes show and are no longer taken. */
    votingClosed?: boolean
    /** Reason an identified viewer cannot vote on this row's board (authz). */
    noAccessReason?: string
    ensureSessionThen: (callback: () => void | Promise<void>) => Promise<void>
    onAuthRequired?: () => void
    onSelect?: () => void
    /**
     * Show the title in the widget's language when the workspace translates
     * feedback posts: the feedback lists, not the composer's similar ideas.
     */
    translate?: boolean
  }) {
    const intl = useIntl()
    const status = post.statusId ? (statusMap.get(post.statusId) ?? null) : null
    const listed = useListedPostTitle(
      'widget',
      post.id,
      post.title,
      usePostTranslationOn() && translate
    )
    return (
      // Two sibling controls, never nested: a button-role ancestor would make
      // the vote button presentational to assistive tech. The open button's
      // ::after is stretched over the row so the whole row stays the tap
      // target; the vote button sits above it.
      <div
        className={cn(
          'relative w-full overflow-hidden flex items-center gap-2 rounded-lg hover:bg-muted/30 transition-colors',
          compact ? 'px-1.5 py-1' : 'px-2 py-1.5'
        )}
      >
        <div className="relative z-10 shrink-0">
          <WidgetVoteButton
            postId={post.id as PostId}
            voteCount={post.voteCount}
            compact={compact}
            onBeforeVote={
              canVote
                ? async () => {
                    let success = false
                    await ensureSessionThen(() => {
                      success = true
                    })
                    return success
                  }
                : undefined
            }
            noAccessReason={!canVote && !votingClosed ? noAccessReason : undefined}
            onAuthRequired={!canVote && !votingClosed ? onAuthRequired : undefined}
            closed={votingClosed}
          />
        </div>
        <button
          type="button"
          onClick={onSelect}
          className={cn(
            'flex-1 min-w-0 text-start cursor-pointer outline-none',
            'after:absolute after:inset-0 after:rounded-lg',
            'focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring/50'
          )}
        >
          <div className="flex items-center gap-1.5">
            {status && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
                <span
                  className="size-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: status.color }}
                />
                <span>{status.name}</span>
              </span>
            )}
            {showBoard && post.board && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground/60">
                <Squares2X2Icon className="h-2.5 w-2.5 text-muted-foreground/40" />
                <span>{post.board.name}</span>
              </span>
            )}
            {post.commentCount > 0 && (
              <span className="ms-auto inline-flex items-center gap-0.5 text-[11px] text-muted-foreground/60 tabular-nums">
                <ChatBubbleLeftIcon className="h-2.5 w-2.5 text-muted-foreground/40" aria-hidden />
                <span aria-hidden>{post.commentCount}</span>
                <span className="sr-only">
                  <FormattedMessage
                    id="widget.home.row.comments"
                    defaultMessage="{count, plural, one {# comment} other {# comments}}"
                    values={{ count: post.commentCount }}
                  />
                </span>
              </span>
            )}
          </div>
          <p
            className={`font-medium text-foreground line-clamp-1 ${compact ? 'text-xs' : 'text-sm'}`}
            {...(listed.translated ? contentLangProps(intl.locale) : {})}
          >
            {listed.title}
          </p>
        </button>
      </div>
    )
  },
  (prev, next) =>
    prev.post === next.post &&
    prev.statusMap === next.statusMap &&
    prev.showBoard === next.showBoard &&
    prev.compact === next.compact &&
    prev.translate === next.translate &&
    prev.canVote === next.canVote &&
    prev.votingClosed === next.votingClosed &&
    prev.noAccessReason === next.noAccessReason
)

// The board picker shows only once the visitor starts writing, so its select
// and positioning code load behind this boundary, warmed when the title gets
// focus, instead of in the widget's first load.
function loadBoardSelect() {
  return lazyWithPreload(() => import('./widget-board-select'), 'WidgetBoardSelect')
}
// React keeps a failed lazy component failed, so a failure swaps in a fresh
// one and the next time the row mounts it tries the import again.
let boardSelect = loadBoardSelect()
const preloadBoardSelect = () => boardSelect.preload()

/**
 * Keeps a picker that failed to load (a widget left open across a deploy, its
 * old chunk gone) inside the "Posting to" row: the row shows the placeholder,
 * the draft stays, and Post still goes to the board the composer chose.
 */
class BoardSelectBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    boardSelect = loadBoardSelect()
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/** The picker's closed trigger, drawn without the select while it loads. */
function BoardSelectPlaceholder({ name }: { name: string | undefined }) {
  const intl = useIntl()
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 px-1.5 text-xs font-medium whitespace-nowrap',
        name ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      {name ??
        intl.formatMessage({
          id: 'widget.home.posting.selectBoard',
          defaultMessage: 'Select a board',
        })}
      {/* The trigger's chevron is size-4. */}
      <span aria-hidden className="size-4" />
    </span>
  )
}

/**
 * The title as typed, held outside React state: the field and the similar-ideas
 * search read it as it changes, and the composer reads it when it acts on
 * it, so a keystroke renders the field and the search, not the composer.
 */
type TitleStore = ValueStore<string>

const createTitleStore = (): TitleStore => createValueStore('')

function TitleInput({
  title,
  inputRef,
  expanded,
  onType,
  onFocus,
}: {
  title: TitleStore
  inputRef: RefObject<HTMLInputElement | null>
  expanded: boolean
  onType: (value: string) => void
  onFocus: () => void
}) {
  const intl = useIntl()
  const value = useStoreValue(title)
  return (
    <input
      ref={inputRef}
      type="text"
      placeholder={intl.formatMessage({
        id: 'widget.home.input.placeholder',
        defaultMessage: "What's on your mind?",
      })}
      value={value}
      aria-label={intl.formatMessage({
        id: 'widget.home.input.label',
        defaultMessage: 'Feedback title',
      })}
      onChange={(e) => {
        title.set(e.target.value)
        onType(e.target.value)
      }}
      onFocus={onFocus}
      dir="auto"
      className="typed-field flex-1 bg-transparent border-0 outline-none text-foreground placeholder:text-muted-foreground/50 placeholder:font-normal caret-primary-ink transition-[font-size,font-weight] duration-200 ease-[cubic-bezier(0.42,0,0.58,1)]"
      style={{
        fontSize: expanded ? '1rem' : '0.875rem',
        fontWeight: expanded ? 600 : 400,
      }}
    />
  )
}

/**
 * Ideas like the one being written, searched once the title's typing pauses.
 * A later keystroke cancels a search still waiting or in flight.
 */
function SimilarIdeas({
  title,
  sessionVersion,
  statusMap,
  rowCanVote,
  rowClosed,
  ensureSessionThen,
  noAccessReason,
  onAuthRequired,
  onPostSelect,
}: {
  title: TitleStore
  sessionVersion: number
  statusMap: Map<string, StatusInfo>
  rowCanVote: (boardId: string | undefined) => boolean
  rowClosed: (boardId: string | undefined) => boolean
  ensureSessionThen: (callback: () => void | Promise<void>) => Promise<void>
  noAccessReason?: string
  onAuthRequired: (postId: string) => void
  onPostSelect?: (postId: string) => void
}) {
  const value = useStoreValue(title)
  const [similarPostResults, setSimilarPostResults] = useState<SearchResult | null>(null)
  const [isSimilarSearching, setIsSimilarSearching] = useState(false)
  const similarDebounceRef = useRef<ReturnType<typeof setTimeout>>(null)

  useEffect(() => {
    if (similarDebounceRef.current) clearTimeout(similarDebounceRef.current)
    const q = value.trim()
    if (q.length < SIMILAR_MIN_LENGTH) {
      setSimilarPostResults(null)
      setIsSimilarSearching(false)
      return
    }
    const cached = similarSearchCacheGet(sessionVersion, q)
    if (cached) {
      setSimilarPostResults(cached)
      setIsSimilarSearching(false)
      return
    }
    // Drop the previous identity's hits before the new request lands.
    setSimilarPostResults(null)
    setIsSimilarSearching(true)
    const controller = new AbortController()
    similarDebounceRef.current = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q, limit: '5' })
        const res = await fetch(`/api/widget/search?${params}`, {
          signal: controller.signal,
          headers: getWidgetAuthHeaders(),
        })
        if (!res.ok) {
          setSimilarPostResults({ posts: [] })
          return
        }
        const json = await res.json()
        const result: SearchResult = { posts: json.data?.posts ?? [] }
        similarSearchCacheSet(sessionVersion, q, result)
        setSimilarPostResults(result)
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return
        setSimilarPostResults({ posts: [] })
      } finally {
        setIsSimilarSearching(false)
      }
    }, 300)
    return () => {
      if (similarDebounceRef.current) clearTimeout(similarDebounceRef.current)
      controller.abort()
    }
  }, [value, sessionVersion])

  return (
    <HeightPresence
      show={!isSimilarSearching && !!similarPostResults && similarPostResults.posts.length > 0}
      duration={150}
      easing={EASE.easeOut}
    >
      <div className="px-3 pb-2">
        <p className="text-[11px] font-medium text-muted-foreground/60 flex items-center gap-1 mb-1.5">
          <LightBulbIcon className="w-3 h-3" />
          <FormattedMessage id="widget.home.similar.heading" defaultMessage="Similar posts" />
        </p>
        <div className="space-y-0.5">
          {(similarPostResults?.posts ?? []).slice(0, 3).map((post) => (
            <WidgetPostRow
              key={post.id}
              post={post}
              statusMap={statusMap}
              compact
              canVote={rowCanVote(post.board?.id)}
              votingClosed={rowClosed(post.board?.id)}
              ensureSessionThen={ensureSessionThen}
              noAccessReason={noAccessReason}
              onAuthRequired={() => onAuthRequired(post.id)}
              onSelect={() => onPostSelect?.(post.id)}
            />
          ))}
        </div>
      </div>
    </HeightPresence>
  )
}

// ── Main component ──

export function WidgetHomeAnimated({
  initialPosts,
  initialHasMore = false,
  statuses,
  boards,
  boardPermissions,
  defaultBoard,
  initialBoardSlug,
  confirmedBoardSlugs,
  composeRequest,
  collapseRequest,
  onPostSelect,
  onPostCreated,
}: WidgetHomeProps) {
  const intl = useIntl()
  const {
    ensureSession,
    ensureSessionThen,
    isIdentified,
    hmacRequired,
    user,
    emitEvent,
    metadata,
    getSessionVersion,
    sessionVersion,
  } = useWidgetAuth()
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)

  const [title] = useState(createTitleStore)
  // Submit waits for a title; this changes when the first character arrives
  // or the last one goes, not with every keystroke.
  const hasTitle = useStoreValue(title, (value) => value.trim() !== '')
  const [expanded, setExpanded] = useState(false)
  // The pencil shows at once when the composer collapses, and shrinks out of
  // the row (closing the gap after it) when it expands.
  const pencil = usePresence<HTMLDivElement>(!expanded, (el) =>
    el.animate(
      { opacity: 0, transform: 'scale(0.8)', width: '0px', marginRight: '-10px' },
      { duration: 200, easing: EASE.easeInOut, fill: 'forwards' }
    )
  )
  const [selectedBoardId, setSelectedBoardId] = useState(() =>
    resolveComposeBoardId(boards, undefined, defaultBoard)
  )
  const fieldAnswers = useBoardFieldAnswers(
    boards.find((b) => b.id === selectedBoardId)?.customFields,
    selectedBoardId
  )
  const composeBoardDirtyRef = useRef(false)
  const handleComposeBoardChange = useCallback((id: string) => {
    composeBoardDirtyRef.current = true
    setSelectedBoardId(id)
  }, [])
  // The details as written. Typing keeps them here rather than in state, so a
  // keystroke never re-renders the composer around the editor; the post reads
  // them (serialized once) when it is submitted. Only the open composer's
  // editor writes them: a closing one is still on screen while it animates
  // out. `editorContent` is what the editor is handed as its value, which only
  // a host prefill sets.
  const detailsRef = useRef<Pick<EditorDocument, 'json' | 'html'> | null>(null)
  const [editorContent, setEditorContent] = useState<JSONContent | null>(null)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const handleEditorChange = useCallback((document: EditorDocument) => {
    if (expandedRef.current) detailsRef.current = document
  }, [])

  // Host `open({ view: 'new-post' })` lands here. Nonce (not title/board) is
  // the trigger so a second identical command still expands and reapplies.
  useEffect(() => {
    if (!composeRequest) return
    composeBoardDirtyRef.current = false
    setExpanded(true)
    if (composeRequest.title) title.set(composeRequest.title)
    if (composeRequest.body) {
      const next = composeBodyFromPlainText(composeRequest.body)
      detailsRef.current = { json: () => next.json, html: () => next.html }
      setEditorContent(next.json)
    }
    setSelectedBoardId(resolveComposeBoardId(boards, composeRequest.boardSlug, defaultBoard))
    inputRef.current?.focus({ preventScroll: true })
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- nonce is the command identity
  }, [composeRequest?.nonce])

  // Identify can grow the visitor-visible list (members-only slugs). Re-apply
  // a requested slug only when it just appeared — not when the visitor already
  // picked another board after open().
  const visibleBoardSlugs = useMemo(() => new Set(boards.map((b) => b.slug)), [boards])
  const prevVisibleBoardSlugsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const next = visibleBoardSlugs
    const prev = prevVisibleBoardSlugsRef.current
    prevVisibleBoardSlugsRef.current = next
    const slug = composeRequest?.boardSlug
    if (!shouldReapplyComposeBoard(slug, prev, next, composeBoardDirtyRef.current)) return
    const match = boards.find((b) => b.slug === slug)
    if (match) setSelectedBoardId(match.id)
  }, [visibleBoardSlugs, boards, composeRequest?.boardSlug, composeRequest?.nonce])

  // After identify/logout the live list is authoritative. Keep a stale
  // members-only selection through the anonymous first paint (identify may
  // grant it). Once this session's fetch lands, fill an empty selection or
  // replace one the visitor can no longer see. Honour open({ board }) unless
  // the visitor has since picked a board themselves.
  useEffect(() => {
    if (sessionVersion === INITIAL_SESSION_VERSION) return
    if (!shouldResetComposeBoard(selectedBoardId, boards, confirmedBoardSlugs)) return
    const requestedSlug = composeBoardDirtyRef.current ? undefined : composeRequest?.boardSlug
    setSelectedBoardId(resolveComposeBoardId(boards, requestedSlug, defaultBoard))
  }, [
    sessionVersion,
    selectedBoardId,
    boards,
    confirmedBoardSlugs,
    defaultBoard,
    composeRequest?.boardSlug,
  ])

  // Per-board capability, server-computed for the request actor. The widget
  // route refetches boardPermissions with the Bearer identity (keyed on
  // sessionVersion), so for an identified viewer this already reflects the real
  // actor and for an anonymous one it's the anonymous baseline — no client-side
  // isIdentified OR, which would advertise CTAs on segments/team boards the
  // actor cannot act on (#191). Submit follows the selected board; each feed
  // card's vote follows its own board. Unknown board → deny.
  const rowCanVote = useCallback(
    (boardId: string | undefined) => !!boardId && (boardPermissions?.[boardId]?.canVote ?? false),
    [boardPermissions]
  )
  const rowClosed = useCallback(
    (boardId: string | undefined) => !!boardId && (boardPermissions?.[boardId]?.readOnly ?? false),
    [boardPermissions]
  )
  const canPost = boardPermissions?.[selectedBoardId]?.canSubmit ?? false
  // A read-only board takes no posts: the footer says so and the submit
  // button goes away.
  const selectedReadOnly = boardPermissions?.[selectedBoardId]?.readOnly ?? false
  // An identified viewer denied by the selected board's submit tier (segments/
  // team) is an authorization failure — surface it instead of "Posting as X".
  // An anonymous visitor on a members-only board must sign in via the host
  // app / portal; there is no inline email capture (see GH issue #300).
  const submitNoAccess = isIdentified && !!selectedBoardId && !canPost
  const signInRequired = !isIdentified && !!selectedBoardId && !canPost
  const [isSubmitting, setIsSubmitting] = useState(false)
  const attemptId = useRef<string | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  // Only an identified visitor attaches files, never an anonymous one.
  const attach = useAttachFiles()
  const canAttach = isIdentified && canPost

  // The editor swallows onImageUpload rejections, so a failed session mint
  // would otherwise look like the attach did nothing (GH #464). Other upload
  // failures (type/size/server) keep their existing behaviour.
  const handleUploadStart = useCallback(() => setError(null), [])
  const handleUploadError = useCallback(
    (err: Error) => {
      if (!(err instanceof WidgetSessionError)) return
      setError(
        intl.formatMessage({
          id: 'widget.home.form.errorSession',
          defaultMessage: 'Could not create session. Please try again.',
        })
      )
    },
    [intl]
  )
  const { upload: uploadMedia } = useWidgetMediaUpload({
    onStart: handleUploadStart,
    onError: handleUploadError,
  })

  const [activeBoardSlug, setActiveBoardSlug] = useState<string | null>(
    () => initialBoardSlug ?? null
  )
  // After identify/logout the live board list is authoritative. Keep the SDK
  // `?board=` filter through the anonymous first paint (identify may grant it).
  useEffect(() => {
    if (sessionVersion === INITIAL_SESSION_VERSION) return
    if (!shouldClearInvisibleBoardFilter(activeBoardSlug, confirmedBoardSlugs)) return
    setActiveBoardSlug(null)
  }, [sessionVersion, activeBoardSlug, confirmedBoardSlugs])
  const pills = usePillsScroll()
  const [popularSearch, setPopularSearch] = useState('')
  const [debouncedPopularSearch, setDebouncedPopularSearch] = useState('')
  const popularSearchDebounceRef = useRef<ReturnType<typeof setTimeout>>(null)
  const [popularSearchOpen, setPopularSearchOpen] = useState(false)
  const popularSearchInputRef = useRef<HTMLInputElement>(null)

  const statusMap = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses])

  // Infinite query for popular ideas — page 1 seeded from SSR, pages 2+ fetched on scroll
  const {
    data: postsData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetching: isFetchingPosts,
  } = useInfiniteQuery({
    queryKey: widgetQueryKeys.popularPosts.list(activeBoardSlug, sessionVersion),
    queryFn: async ({ pageParam }) => {
      const page = await widgetListPublicPostsFn({
        data: {
          sort: 'top',
          page: pageParam,
          limit: 20,
          boardSlug: activeBoardSlug ?? undefined,
        },
        headers: getWidgetAuthHeaders(),
      })
      return { ...page, items: page.items.map(toWidgetPost) }
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length + 1 : undefined),
    // Seed from SSR only on the anonymous first paint for the same board
    // filter the loader used (`?board=` or All). Identify re-keys this
    // query so members-only boards refetch with the Bearer actor.
    initialData:
      activeBoardSlug === (initialBoardSlug ?? null) && sessionVersion === INITIAL_SESSION_VERSION
        ? {
            pages: [{ items: initialPosts, total: undefined, hasMore: initialHasMore }],
            pageParams: [1],
          }
        : undefined,
  })

  const allPopularPosts: WidgetPost[] = useMemo(
    () => postsData?.pages.flatMap((page) => page.items) ?? [],
    [postsData]
  )

  const postsSentinelRef = useInfiniteScroll({
    hasMore: hasNextPage ?? false,
    isFetching: isFetchingNextPage,
    onLoadMore: fetchNextPage,
  })

  // Search query for popular ideas — replaces infinite list when active
  const {
    data: popularSearchData,
    isFetching: isPopularSearchFetching,
    isPlaceholderData: isPopularSearchStale,
  } = useQuery({
    queryKey: widgetQueryKeys.popularSearch.query(
      debouncedPopularSearch,
      activeBoardSlug,
      sessionVersion
    ),
    queryFn: async () => {
      const params = new URLSearchParams({ q: debouncedPopularSearch, limit: '20' })
      if (activeBoardSlug) params.set('board', activeBoardSlug)
      const res = await fetch(`/api/widget/search?${params}`, {
        headers: getWidgetAuthHeaders(),
      })
      const json = await res.json()
      return { posts: (json.data?.posts ?? []) as WidgetPost[] }
    },
    enabled: debouncedPopularSearch.length > 0,
    // Refining a query keeps the previous hits on screen (dimmed) instead of
    // blinking the list empty between keystrokes. Drop them when the session
    // changes so a later identity never sees the previous visitor's titles.
    placeholderData: (prev, prevQuery) =>
      widgetQueryKeySameSession(prevQuery?.queryKey, sessionVersion) ? prev : undefined,
  })
  // Typed-but-unsettled (debounce window), or fetching, or showing hits that
  // belong to the previous query.
  const popularSearchPending =
    isPopularSearchFetching || isPopularSearchStale || popularSearch !== debouncedPopularSearch
  const popularSearchPosts = popularSearchData?.posts ?? []

  const handleAuthRequired = useCallback(
    (postId: string) => {
      if (!hmacRequired && onPostSelect) {
        onPostSelect(postId)
      } else {
        sendToHost({ type: 'quackback:navigate', url: `${window.location.origin}/auth/login` })
      }
    },
    [hmacRequired, onPostSelect]
  )

  // An identified viewer denied by the board's vote tier (segments/team) is an
  // authorization failure, not auth: the vote button shows this as a dimmed
  // tooltip. An anonymous viewer is routed to sign in (onAuthRequired) instead.
  const voteNoAccessReason = isIdentified
    ? intl.formatMessage({
        id: 'widget.vote.noAccess',
        defaultMessage: "You don't have access to vote on this board",
      })
    : undefined

  // Debounce popular ideas search
  useEffect(() => {
    if (popularSearchDebounceRef.current) clearTimeout(popularSearchDebounceRef.current)
    popularSearchDebounceRef.current = setTimeout(() => {
      setDebouncedPopularSearch(popularSearch)
    }, 300)
    return () => {
      if (popularSearchDebounceRef.current) clearTimeout(popularSearchDebounceRef.current)
    }
  }, [popularSearch])

  useEffect(() => {
    if (popularSearchOpen) {
      popularSearchInputRef.current?.focus()
    } else {
      setPopularSearch('')
    }
  }, [popularSearchOpen])

  function collapseForm() {
    attemptId.current = undefined
    setExpanded(false)
    title.set('')
    detailsRef.current = null
    setEditorContent(null)
    setError(null)
    fieldAnswers.reset()
    attach.reset()
  }

  // Host `open({ view: 'feedback' })` lands here: the list, not a composer
  // left open by an earlier new-post command or by the visitor.
  const collapseForHost = useEffectEvent(collapseForm)
  useEffect(() => {
    if (!collapseRequest) return
    if (composeRequest && composeRequest.nonce > collapseRequest) return
    collapseForHost()
  }, [collapseRequest])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const typedTitle = title.get()
    if (!typedTitle.trim() || !selectedBoardId || isSubmitting || attach.holdSubmit) return
    // The server refuses a post without the board's required answers.
    if (canPost && !fieldAnswers.check()) return

    setIsSubmitting(true)
    setError(null)
    attach.setRefusal(null)

    try {
      if (!canPost) {
        if (!isIdentified) {
          // Anonymous visitor on a members-only board: identity comes from the
          // host app's SSO identify or a portal sign-in, never inline email
          // capture (GH issue #300).
          sendToHost({ type: 'quackback:navigate', url: `${window.location.origin}/auth/login` })
          setIsSubmitting(false)
          return
        }
        // Identified actor who does not satisfy the board's submit tier
        // (segments/team) — authorization, not auth. The submit button is
        // disabled, but an Enter-key submit can still reach here: surface the
        // reason rather than fall through and fire a createPost the server
        // would reject.
        setError(
          intl.formatMessage({
            id: 'widget.home.form.noAccess',
            defaultMessage: "You don't have access to post on this board",
          })
        )
        setIsSubmitting(false)
        return
      } else if (!isIdentified) {
        const ok = await ensureSession()
        if (!ok) {
          setError(
            intl.formatMessage({
              id: 'widget.home.form.errorSession',
              defaultMessage: 'Could not create session. Please try again.',
            })
          )
          setIsSubmitting(false)
          return
        }
      }

      const [
        { getWidgetAuthHeaders },
        { widgetCreatePublicPostFn },
        { throwIfAttachmentRefusal },
        { throwIfPortalAccessRefusal },
      ] = await Promise.all([
        import('@/lib/client/widget-auth'),
        import('@/lib/server/functions/widget/posts'),
        import('@/lib/shared/files/attachment-refusal'),
        import('@/lib/shared/widget/portal-access-refusal'),
      ])
      // Headers and session version are captured together: the vote the
      // server casts belongs to whichever principal made this request, even
      // if the host identifies or clears the visitor while it is in flight.
      const headers = getWidgetAuthHeaders()
      const votedPostsKey = widgetQueryKeys.votedPosts.bySession(getSessionVersion())
      const details = detailsRef.current
      const result = throwIfAttachmentRefusal(
        throwIfPortalAccessRefusal(
          await widgetCreatePublicPostFn({
            data: {
              boardId: selectedBoardId,
              attemptId: (attemptId.current ??= toUuid(createId('post'))),
              title: typedTitle.trim(),
              content: (details?.html() ?? '').trim(),
              contentJson: details?.json() as TiptapContent | undefined,
              metadata: metadata ?? undefined,
              ...fieldAnswers.payload,
              ...(canAttach && attach.attachments?.length
                ? { attachments: attach.attachments }
                : {}),
            },
            headers,
          })
        )
      )

      emitEvent('post:created', {
        id: result.id,
        title: result.title,
        board: result.board,
        statusId: result.statusId ?? null,
      })

      // The server auto-upvotes the author; reflect that immediately so the
      // success card shows a cast vote instead of an inviting empty 0 — a
      // click on that would silently remove the server's vote. The seed is
      // written explicitly (when this submit minted the first session there
      // are no rows yet, so no query for the key exists to update) and then
      // invalidated: the refetch replaces it with the server's complete set,
      // so a visitor whose earlier votes were not cached yet does not see
      // them vanish for the stale window, and a fetch that started before
      // the post existed is cancelled rather than landing over the seed.
      queryClient.setQueryData<Set<string>>(
        votedPostsKey,
        (old) => new Set([...(old ?? []), result.id])
      )
      void queryClient.invalidateQueries({ queryKey: votedPostsKey })
      onPostCreated?.({
        id: result.id,
        title: result.title,
        voteCount: Math.max(result.voteCount ?? 0, 1),
        statusId: result.statusId ?? null,
        board: result.board,
        pendingReview: result.pendingReview,
      })

      collapseForm()
    } catch (err) {
      // A file the server would not take is worded under the files.
      // The module is loaded by now (the submit above imported it); if even
      // that failed, the error is not a refusal and gets the generic line.
      const refusal = await import('@/lib/shared/files/attachment-refusal')
        .then((m) => m.attachmentRefusalCodeOf(err))
        .catch(() => null)
      if (refusal) {
        attach.setRefusal(refusal)
        return
      }
      // The board's fields changed since the widget loaded them: fetch them
      // again so the composer shows the questions the board asks now.
      if (isFieldsRefusal(err)) {
        void queryClient.invalidateQueries({ queryKey: ['widget', 'boardCapabilities'] })
      }
      setError(
        isBlockedRefusal(err)
          ? intl.formatMessage({
              id: 'widget.blocked',
              defaultMessage: "You can't post, vote or comment here.",
            })
          : isPortalAccessRefusal(err)
            ? intl.formatMessage({
                id: 'widget.home.form.noAccess',
                defaultMessage: "You don't have access to post on this board",
              })
            : isReadOnlyRefusal(err)
              ? intl.formatMessage({
                  id: 'widget.readOnly',
                  defaultMessage: "This board isn't taking new feedback right now.",
                })
              : isFieldsRefusal(err)
                ? intl.formatMessage({
                    id: 'widget.home.form.errorFieldsChanged',
                    defaultMessage:
                      "This board's questions may have changed. Check them and try again.",
                  })
                : intl.formatMessage({
                    id: 'widget.home.form.errorNetwork',
                    defaultMessage: 'Network error. Please try again.',
                  })
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const canSubmitForm = hasTitle && selectedBoardId && canPost
  const WidgetBoardSelect = boardSelect.Component
  const boardPlaceholder = (
    <BoardSelectPlaceholder name={boards.find((b) => b.id === selectedBoardId)?.name} />
  )

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full">
      <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
        <div className="w-full px-3 pt-2 pb-3">
          <div
            className="rounded-lg border border-border bg-card overflow-hidden transition-shadow duration-200 ease-[cubic-bezier(0.42,0,0.58,1)]"
            style={{
              boxShadow: expanded
                ? '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)'
                : '0 1px 2px 0 rgb(0 0 0 / 0.05)',
            }}
          >
            <HeightPresence
              show={expanded && boards.length > 0}
              duration={200}
              easing={EASE.easeInOut}
            >
              <div className="flex items-center px-3 pt-2.5 pb-0.5">
                <span className="text-[11px] text-muted-foreground me-1">
                  <FormattedMessage
                    id="widget.home.posting.postingTo"
                    defaultMessage="Posting to"
                  />
                </span>
                <BoardSelectBoundary fallback={boardPlaceholder}>
                  <Suspense fallback={boardPlaceholder}>
                    <WidgetBoardSelect
                      boards={boards}
                      value={selectedBoardId}
                      onValueChange={handleComposeBoardChange}
                    />
                  </Suspense>
                </BoardSelectBoundary>
              </div>
            </HeightPresence>

            <div className="flex items-center gap-2.5 px-3 py-2.5">
              {pencil.mounted && (
                <div
                  ref={pencil.ref}
                  className="flex-shrink-0 w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center"
                >
                  <PencilIcon className="w-3.5 h-3.5 text-primary-ink" />
                </div>
              )}

              <TitleInput
                title={title}
                inputRef={inputRef}
                expanded={expanded}
                onType={(val) => {
                  if (val && !expanded) setExpanded(true)
                  if (!val && expanded && !detailsRef.current?.html().trim()) setExpanded(false)
                }}
                onFocus={() => {
                  preloadBoardSelect()
                  if (title.get() && !expanded) setExpanded(true)
                }}
              />
            </div>

            <HeightPresence show={expanded} duration={250} easing="cubic-bezier(0.4, 0, 0.2, 1)">
              <FadeInOnMount duration={200} delay={100} className="px-3 pb-2">
                <Suspense fallback={<RichTextEditorPlaceholder minHeight="80px" />}>
                  <LazyRichTextEditor
                    value={editorContent || ''}
                    onDocumentChange={handleEditorChange}
                    placeholder={intl.formatMessage({
                      id: 'widget.home.input.details',
                      defaultMessage: 'Add more details...',
                    })}
                    minHeight="80px"
                    borderless
                    features={{
                      headings: true,
                      codeBlocks: true,
                      taskLists: true,
                      blockquotes: true,
                      dividers: true,
                      tables: true,
                      images: true,
                      videos: true,
                      embeds: true,
                      quackbackEmbeds: true,
                      bubbleMenu: true,
                      slashMenu: true,
                    }}
                    onImageUpload={uploadMedia}
                    onVideoUpload={uploadMedia}
                    // Each paragraph reads in its own direction, like the title.
                    className="typed-field text-sm"
                  />
                </Suspense>
                {canAttach && (
                  <AttachFilesField control={attach} Field={LazyWidgetOwnerAttachmentsField} />
                )}
              </FadeInOnMount>

              <WidgetBoardFields answers={fieldAnswers} />

              <SimilarIdeas
                title={title}
                sessionVersion={sessionVersion}
                statusMap={statusMap}
                rowCanVote={rowCanVote}
                rowClosed={rowClosed}
                ensureSessionThen={ensureSessionThen}
                noAccessReason={voteNoAccessReason}
                onAuthRequired={handleAuthRequired}
                onPostSelect={onPostSelect}
              />

              {error && (
                <div className="px-3 pb-2">
                  <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {error}
                  </div>
                </div>
              )}

              <FadeInOnMount
                duration={200}
                delay={150}
                className="border-t border-border bg-muted/30"
              >
                <div className="flex items-center justify-between px-3 py-2">
                  <p className="text-[11px] text-muted-foreground truncate me-2">
                    {selectedReadOnly ? (
                      <FormattedMessage
                        id="widget.readOnly"
                        defaultMessage="This board isn't taking new feedback right now."
                      />
                    ) : submitNoAccess ? (
                      <FormattedMessage
                        id="widget.home.posting.noAccess"
                        defaultMessage="You don't have access to post on this board"
                      />
                    ) : boards.length > 0 && !selectedBoardId ? (
                      // Submit is disabled until a board is picked; say so
                      // rather than leaving a dead button unexplained.
                      <FormattedMessage
                        id="widget.home.posting.chooseBoard"
                        defaultMessage="Choose a board to post"
                      />
                    ) : user ? (
                      <FormattedMessage
                        id="widget.home.posting.postingAs"
                        defaultMessage="Posting as {name}"
                        values={{
                          name: (
                            <Written className="font-medium text-foreground">
                              {shownName(user.name, user.email)}
                            </Written>
                          ),
                        }}
                      />
                    ) : signInRequired ? (
                      <FormattedMessage
                        id="widget.home.posting.signInRequired"
                        defaultMessage="Sign in to post on this board"
                      />
                    ) : (
                      <FormattedMessage
                        id="widget.home.posting.postingAnonymously"
                        defaultMessage="Posting anonymously"
                      />
                    )}
                  </p>
                  <div className="flex items-center gap-1.5">
                    {canAttach && (
                      <AttachFilesButton
                        control={attach}
                        disabled={isSubmitting}
                        className="size-7"
                      />
                    )}
                    <button
                      type="button"
                      onClick={collapseForm}
                      className="px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <FormattedMessage id="widget.home.form.cancel" defaultMessage="Cancel" />
                    </button>
                    {!selectedReadOnly && (
                      <button
                        type="submit"
                        disabled={!canSubmitForm || isSubmitting || attach.holdSubmit}
                        className="px-3 py-1 text-xs font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                      >
                        {isSubmitting ? (
                          <FormattedMessage
                            id="widget.home.form.submitting"
                            defaultMessage="Posting..."
                          />
                        ) : (
                          <FormattedMessage id="widget.home.form.submit" defaultMessage="Post" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </FadeInOnMount>
            </HeightPresence>
          </div>

          {/* Popular ideas */}
          <div className="mt-2">
            <div className="flex items-center justify-between px-1 h-7">
              {popularSearchOpen ? (
                <div className="flex items-center gap-1.5 flex-1 min-w-0">
                  <MagnifyingGlassIcon className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
                  <input
                    ref={popularSearchInputRef}
                    type="text"
                    value={popularSearch}
                    onChange={(e) => setPopularSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault()
                      if (e.key === 'Escape') {
                        // Own the first Escape (the shell closes the widget on
                        // an unhandled one): clear or close the search instead.
                        e.preventDefault()
                        if (popularSearch) setPopularSearch('')
                        else setPopularSearchOpen(false)
                      }
                    }}
                    placeholder={intl.formatMessage({
                      id: 'widget.home.popular.search.placeholder',
                      defaultMessage: 'Search posts...',
                    })}
                    aria-label={intl.formatMessage({
                      id: 'widget.home.popular.search.label',
                      defaultMessage: 'Search popular posts',
                    })}
                    dir="auto"
                    className="typed-field flex-1 min-w-0 h-5 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/50 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setPopularSearchOpen(false)}
                    aria-label={intl.formatMessage({
                      id: 'widget.home.popular.search.close',
                      defaultMessage: 'Close search',
                    })}
                    className="shrink-0 text-muted-foreground/60 hover:text-foreground transition-colors"
                  >
                    <XMarkIcon className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-[11px] font-medium text-muted-foreground/60 uppercase tracking-wide">
                    <FormattedMessage
                      id="widget.home.popular.heading"
                      defaultMessage="Popular posts"
                    />
                  </p>
                  <button
                    type="button"
                    onClick={() => setPopularSearchOpen(true)}
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 hover:bg-muted/50 hover:text-foreground transition-colors"
                    aria-label={intl.formatMessage({
                      id: 'widget.home.popular.search.aria',
                      defaultMessage: 'Search posts',
                    })}
                  >
                    <MagnifyingGlassIcon className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>

            {boards.length >= 2 && (
              <div className="relative mb-2">
                <div
                  ref={pills.ref}
                  className="flex gap-1 overflow-x-auto scrollbar-none px-1 pb-0.5"
                >
                  {/* Explicit "All" (matching the changelog filter) — re-tapping
                      the active board to clear it was undiscoverable. */}
                  <button
                    type="button"
                    onClick={() => setActiveBoardSlug(null)}
                    aria-pressed={activeBoardSlug === null}
                    className={`rounded-full text-xs px-2 py-0.5 whitespace-nowrap transition-colors shrink-0 ${
                      activeBoardSlug === null
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <FormattedMessage id="widget.home.boards.all" defaultMessage="All" />
                  </button>
                  {boards.map((board) => (
                    <button
                      key={board.id}
                      type="button"
                      onClick={() =>
                        setActiveBoardSlug(activeBoardSlug === board.slug ? null : board.slug)
                      }
                      aria-pressed={activeBoardSlug === board.slug}
                      className={`rounded-full text-xs px-2 py-0.5 whitespace-nowrap transition-colors shrink-0 ${
                        activeBoardSlug === board.slug
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      <span>{board.name}</span>
                    </button>
                  ))}
                </div>
                {pills.canScrollLeft && (
                  <button
                    type="button"
                    onClick={() => pills.scrollBy(-120)}
                    className="absolute start-0 top-0 bottom-0.5 flex items-center ps-0.5 pe-6 bg-gradient-to-r from-background via-background/80 to-transparent"
                    aria-label={intl.formatMessage({
                      id: 'widget.home.scroll.ariaLeft',
                      defaultMessage: 'Scroll left',
                    })}
                  >
                    <ChevronLeftIcon className="rtl:-scale-x-100 w-3 h-3 text-muted-foreground" />
                  </button>
                )}
                {pills.canScrollRight && (
                  <button
                    type="button"
                    onClick={() => pills.scrollBy(120)}
                    className="absolute end-0 top-0 bottom-0.5 flex items-center pe-0.5 ps-6 bg-gradient-to-l from-background via-background/80 to-transparent"
                    aria-label={intl.formatMessage({
                      id: 'widget.home.scroll.ariaRight',
                      defaultMessage: 'Scroll right',
                    })}
                  >
                    <ChevronRightIcon className="rtl:-scale-x-100 w-3 h-3 text-muted-foreground" />
                  </button>
                )}
              </div>
            )}

            {debouncedPopularSearch.length > 0 && (
              <>
                {popularSearchPending && popularSearchPosts.length === 0 && (
                  <WidgetPostListSkeleton count={4} />
                )}
                {!popularSearchPending && popularSearchPosts.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-8 text-center animate-in fade-in duration-200 motion-reduce:animate-none">
                    <MagnifyingGlassIcon className="w-8 h-8 text-muted-foreground/30 mb-2" />
                    <p className="text-sm font-medium text-muted-foreground/70">
                      <FormattedMessage
                        id="widget.home.popular.search.noResults"
                        defaultMessage="No posts found"
                      />
                    </p>
                    <p className="text-xs text-muted-foreground/50 mt-0.5">
                      <FormattedMessage
                        id="widget.home.popular.search.noResultsHint"
                        defaultMessage="Try a different search term"
                      />
                    </p>
                  </div>
                )}
                {popularSearchPosts.length > 0 && (
                  <div
                    className={cn(
                      'space-y-0.5 transition-opacity duration-200',
                      popularSearchPending && 'opacity-50'
                    )}
                    aria-busy={popularSearchPending || undefined}
                  >
                    {popularSearchPosts.map((post) => (
                      <WidgetPostRow
                        key={post.id}
                        post={post}
                        statusMap={statusMap}
                        translate
                        showBoard
                        canVote={rowCanVote(post.board?.id)}
                        votingClosed={rowClosed(post.board?.id)}
                        ensureSessionThen={ensureSessionThen}
                        noAccessReason={voteNoAccessReason}
                        onAuthRequired={() => handleAuthRequired(post.id)}
                        onSelect={() => onPostSelect?.(post.id)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {debouncedPopularSearch.length === 0 && (
              <>
                {/* Board-pill switch: the list re-keys, so there is nothing to
                    keep on screen — rows-shaped skeleton until page 1 lands. */}
                {isFetchingPosts && !isFetchingNextPage && allPopularPosts.length === 0 && (
                  <WidgetPostListSkeleton />
                )}
                {!isFetchingPosts && allPopularPosts.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-8 text-center animate-in fade-in duration-200 motion-reduce:animate-none">
                    <LightBulbIcon className="w-8 h-8 text-muted-foreground/30 mb-2" />
                    <p className="text-sm font-medium text-muted-foreground/70">
                      {activeBoardSlug ? (
                        <FormattedMessage
                          id="widget.home.popular.emptyBoard"
                          defaultMessage="No posts in this board yet"
                        />
                      ) : (
                        <FormattedMessage
                          id="widget.home.popular.empty"
                          defaultMessage="No posts yet"
                        />
                      )}
                    </p>
                    {!activeBoardSlug && (
                      <p className="text-xs text-muted-foreground/50 mt-0.5">
                        <FormattedMessage
                          id="widget.home.popular.emptyHint"
                          defaultMessage="Be the first to share one!"
                        />
                      </p>
                    )}
                  </div>
                )}
                {allPopularPosts.length > 0 && (
                  <div className="space-y-0.5">
                    {allPopularPosts.map((post) => (
                      <WidgetPostRow
                        key={post.id}
                        post={post}
                        statusMap={statusMap}
                        translate
                        showBoard
                        canVote={rowCanVote(post.board?.id)}
                        votingClosed={rowClosed(post.board?.id)}
                        ensureSessionThen={ensureSessionThen}
                        noAccessReason={voteNoAccessReason}
                        onAuthRequired={() => handleAuthRequired(post.id)}
                        onSelect={() => onPostSelect?.(post.id)}
                      />
                    ))}
                    {hasNextPage && (
                      <div ref={postsSentinelRef} className="min-h-4">
                        {isFetchingNextPage && (
                          <WidgetPostListSkeleton count={3} fade className="pb-1" />
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </form>
  )
}
