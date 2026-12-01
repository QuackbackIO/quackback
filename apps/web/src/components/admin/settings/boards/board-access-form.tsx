import { plainList } from '@/lib/client/plain-list'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { useForm } from 'react-hook-form'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ChatBubbleLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  GlobeAltIcon,
  HandThumbUpIcon,
  InformationCircleIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  PaperAirplaneIcon,
  PencilSquareIcon,
  PlusIcon,
  ShieldCheckIcon,
  TagIcon,
  UsersIcon,
} from '@heroicons/react/24/solid'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { useUpdateBoardAccess } from '@/lib/client/mutations'
import { useSegments } from '@/lib/client/hooks/use-segments-queries'
import { settingsQueries } from '@/lib/client/queries/settings'
import { cn } from '@/lib/shared/utils/cn'
import type { BoardId } from '@quackback/ids'
import {
  ACCESS_TIER_RANK,
  type AccessTier,
  type BoardAccess,
  DEFAULT_BOARD_ACCESS,
  resolveReplyPolicy,
} from '@/lib/shared/db-types'
import { accessForPreset } from '@/lib/shared/schemas/boards'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'

/**
 * Per-board access form (R3 design).
 *
 * Standalone — Moderation now lives on its own settings page
 * (`board-moderation-form.tsx`). This form only edits the access slice
 * of `BoardAccess`; moderation is passed through unchanged on save.
 *
 * Behaviour:
 *   - Permanent 4 × 4 grid (action × tier). Presets are *derived* from
 *     the grid — editing any cell drops you into Custom; restoring all
 *     cells to a preset's tiers flips Custom back. No sticky preset.
 *   - The matrix is always visible — the preset row is a header
 *     summarising the current grid, not a mode switch.
 *   - Workspace `allowAnonymous` master switch acts as a per-cell
 *     ceiling: when off, the `anonymous` cell on vote/comment/submit is
 *     disabled (striped + globe icon) and an effect auto-bumps any cell
 *     currently on `anonymous` up to `authenticated`.
 *   - A switch below the matrix edits `access.replyPolicy` (absent or
 *     `anyone` vs `author-only`) and autosaves with the rest of the form.
 *
 * The persisted shape is `BoardAccess` (see @/lib/shared/db-types).
 */

// ─── Static config ────────────────────────────────────────────────────

interface TierMeta {
  id: AccessTier
  label: MessageDescriptor
  blurb: MessageDescriptor
  icon: React.ComponentType<{ className?: string }>
}

// Tier icons use the semantic muted token so the matrix themes correctly.
const TIERS: readonly TierMeta[] = [
  {
    id: 'anonymous',
    label: { id: 'admin.settings.channels.boardAccess.tierEveryone', defaultMessage: 'Everyone' },
    blurb: {
      id: 'admin.settings.channels.boardAccess.tierEveryoneBlurb',
      defaultMessage: 'No sign-in needed',
    },
    icon: GlobeAltIcon,
  },
  {
    id: 'authenticated',
    label: {
      id: 'admin.settings.channels.boardAccess.tierSignedIn',
      defaultMessage: 'Signed-in users',
    },
    blurb: {
      id: 'admin.settings.channels.boardAccess.tierSignedInBlurb',
      defaultMessage: 'Any signed-in user',
    },
    icon: UsersIcon,
  },
  {
    id: 'segments',
    label: {
      id: 'admin.settings.channels.boardAccess.tierSegments',
      defaultMessage: 'Specific segments',
    },
    blurb: {
      id: 'admin.settings.channels.boardAccess.tierSegmentsBlurb',
      defaultMessage: 'Specific audiences',
    },
    icon: TagIcon,
  },
  {
    id: 'team',
    label: { id: 'admin.settings.channels.boardAccess.tierTeam', defaultMessage: 'Team only' },
    blurb: {
      id: 'admin.settings.channels.boardAccess.tierTeamBlurb',
      defaultMessage: 'Workspace members',
    },
    icon: LockClosedIcon,
  },
] as const

interface ActionMeta {
  id: 'view' | 'vote' | 'comment' | 'submit'
  label: MessageDescriptor
  sub: MessageDescriptor
  icon: React.ComponentType<{ className?: string }>
}

const ACTIONS: readonly ActionMeta[] = [
  {
    id: 'view',
    label: { id: 'admin.settings.channels.boardAccess.actionView', defaultMessage: 'View' },
    sub: {
      id: 'admin.settings.channels.boardAccess.actionViewSub',
      defaultMessage: 'See posts and discussion',
    },
    icon: EyeIcon,
  },
  {
    id: 'vote',
    label: { id: 'admin.settings.channels.boardAccess.actionVote', defaultMessage: 'Vote' },
    sub: {
      id: 'admin.settings.channels.boardAccess.actionVoteSub',
      defaultMessage: 'Upvote posts to signal interest',
    },
    icon: HandThumbUpIcon,
  },
  {
    id: 'comment',
    label: { id: 'admin.settings.channels.boardAccess.actionComment', defaultMessage: 'Comment' },
    sub: {
      id: 'admin.settings.channels.boardAccess.actionCommentSub',
      defaultMessage: 'Reply on existing posts',
    },
    icon: ChatBubbleLeftIcon,
  },
  {
    id: 'submit',
    label: {
      id: 'admin.settings.channels.boardAccess.actionSubmit',
      defaultMessage: 'Submit posts',
    },
    sub: {
      id: 'admin.settings.channels.boardAccess.actionSubmitSub',
      defaultMessage: 'Create new feedback',
    },
    icon: PaperAirplaneIcon,
  },
] as const

type ActionId = (typeof ACTIONS)[number]['id']
type PresetName = 'public' | 'private' | 'custom'

interface PresetMeta {
  id: Exclude<PresetName, 'custom'>
  label: MessageDescriptor
  description: MessageDescriptor
  icon: React.ComponentType<{ className?: string }>
  tiers: Record<ActionId, AccessTier>
}

// The tier mapping per preset is the SERVER source of truth
// (`accessForPreset`, shared by the create server-fn + optimistic insert).
// Picking the four tier fields off it here keeps the preset header in this
// form provably in sync with what create actually persists — a one-sided
// edit can no longer make a fresh Public board render as "Custom".
function tiersForPreset(id: Exclude<PresetName, 'custom'>): Record<ActionId, AccessTier> {
  const a = accessForPreset(id)
  return { view: a.view, vote: a.vote, comment: a.comment, submit: a.submit }
}

// Public — anyone can read; sign-in for any action.
// Private — internal/team boards, hidden from the portal.
export const PRESET_META: readonly PresetMeta[] = [
  {
    id: 'public',
    label: { id: 'admin.settings.channels.boardAccess.presetEveryone', defaultMessage: 'Everyone' },
    description: {
      id: 'admin.settings.channels.boardAccess.presetEveryoneDescription',
      defaultMessage: 'Anyone can view. Sign-in is required to vote, comment, or submit.',
    },
    icon: GlobeAltIcon,
    tiers: tiersForPreset('public'),
  },
  {
    id: 'private',
    label: { id: 'admin.settings.channels.boardAccess.presetTeam', defaultMessage: 'Team only' },
    description: {
      id: 'admin.settings.channels.boardAccess.presetTeamDescription',
      defaultMessage: 'Only workspace members can access this board. Hidden from the portal.',
    },
    icon: LockClosedIcon,
    tiers: tiersForPreset('private'),
  },
] as const

// ─── Workspace anonymous feature flag ─────────────────────────────────

/**
 * Workspace-wide anonymous-interaction ceiling. The legacy trio of
 * per-action toggles was consolidated into a single `features.allowAnonymous`
 * master switch — flipping it off blocks the `anonymous` tier on
 * vote/comment/submit together. View has no ceiling: "anyone can view a
 * public board" is the definition of public access.
 */
const ANON_CEILING_ACTIONS = ['vote', 'comment', 'submit'] as const
type AnonCeilingAction = (typeof ANON_CEILING_ACTIONS)[number]

// ─── Form shape ───────────────────────────────────────────────────────

interface Board {
  id: BoardId
  access: BoardAccess
}

interface BoardAccessFormProps {
  board: Board
}

type FormShape = BoardAccess

interface SegmentItem {
  id: string
  name: string
  count: number
  description?: string | null
}

/** Match the current grid against the preset table. Returns 'custom' when
 *  no preset matches — including any non-empty segment list, since presets
 *  always imply zero segments. */
function deriveActivePreset(values: FormShape): PresetName {
  const segmentsClean = ACTIONS.every((a) => (values.segments[a.id] ?? []).length === 0)
  if (!segmentsClean) return 'custom'
  for (const meta of PRESET_META) {
    if (ACTIONS.every((a) => values[a.id] === meta.tiers[a.id])) return meta.id
  }
  return 'custom'
}

const AUTOSAVE_DELAY_MS = 400

/**
 * `access.replyPolicy` sits beside the matrix rather than in it because it is
 * not a tier: the Comment row still decides who may comment at all, and this
 * narrows that set per post.
 */
const REPLY_POLICY_LABEL: MessageDescriptor = {
  id: 'admin.settings.channels.boardAccess.replyPolicy',
  defaultMessage: 'Only the post author and team members can reply',
}

// ─── Main form ────────────────────────────────────────────────────────

export function BoardAccessForm({ board }: BoardAccessFormProps) {
  const intl = useIntl()
  const mutation = useUpdateBoardAccess()
  const segmentsQuery = useSegments()
  const segments: SegmentItem[] = useMemo(
    () =>
      (segmentsQuery.data ?? []).map((s) => ({
        id: s.id as string,
        name: s.name,
        count: s.memberCount,
        description: s.description,
      })),
    [segmentsQuery.data]
  )

  // Portal feature flags — workspace ceiling for anonymous access. The query
  // is non-suspense so the form keeps rendering when the cache is empty
  // (e.g. in tests). The default falls back to "allowed" so we don't
  // accidentally disable cells before we know better.
  const portalConfigQuery = useQuery({ ...settingsQueries.portalConfig(), retry: false })
  const wsAllowAnonymous: boolean = portalConfigQuery.data?.features?.allowAnonymous ?? true

  const form = useForm<FormShape>({
    defaultValues: board.access ?? DEFAULT_BOARD_ACCESS,
  })

  const [openPicker, setOpenPicker] = useState<ActionId | null>(null)

  // Changes are sent once, after a short pause. The form re-baselines on the
  // value it sends, so undoing an edit after it was sent counts as a new edit.
  const { queue, cancel, hasPending } = useDebouncedSave<FormShape>((next) => {
    mutation.mutate({ boardId: board.id, access: next })
    form.reset(next)
  }, AUTOSAVE_DELAY_MS)

  // Workspace ceiling: when `allowAnonymous` is off, vote/comment/submit cannot
  // sit on 'anonymous', so the form shows them as 'authenticated'. The shown
  // value is not marked dirty: opening the page saves nothing, and the next
  // edit carries the bumped values with it. `form.getValues()` is read so the
  // callback does not depend on `values`.
  const applyCeiling = useCallback(() => {
    if (wsAllowAnonymous) return
    ANON_CEILING_ACTIONS.forEach((id) => {
      if (form.getValues(id) === 'anonymous') {
        form.setValue(id, 'authenticated')
        form.setValue(`segments.${id}`, [])
      }
    })
  }, [wsAllowAnonymous, form])

  // Sync form state when the server-side board.access changes (e.g. after a
  // successful save invalidates the boards query). A refetch never replaces
  // edits that are unsaved, queued or in flight.
  const accessKey = JSON.stringify(board.access)
  const saving = mutation.isPending
  useEffect(() => {
    const next = board.access ?? DEFAULT_BOARD_ACCESS
    const matches = JSON.stringify(form.getValues()) === JSON.stringify(next)
    if (!matches && (form.formState.isDirty || hasPending() || saving)) return
    form.reset(next)
    applyCeiling()
    setOpenPicker(null)
  }, [accessKey, board.access, form, saving, hasPending, applyCeiling])

  useEffect(() => {
    applyCeiling()
  }, [applyCeiling])

  const values = form.watch()

  const activePreset = useMemo(() => deriveActivePreset(values), [values])

  // Validate: any action on the 'segments' tier needs ≥1 segment selected.
  const segsError = useMemo(
    () =>
      ACTIONS.some(
        (a) => values[a.id] === 'segments' && (values.segments[a.id] ?? []).length === 0
      ),
    [values]
  )

  // Actions whose anonymous tier is workspace-blocked. These are always the
  // same three — vote/comment/submit move together — but the banner still
  // renders the list explicitly so the copy stays unambiguous.
  const wsBlockedActions = useMemo(
    () =>
      wsAllowAnonymous
        ? []
        : ACTIONS.filter((a): a is ActionMeta =>
            ANON_CEILING_ACTIONS.includes(a.id as AnonCeilingAction)
          ),
    [wsAllowAnonymous]
  )

  const dirty = form.formState.isDirty

  const handlePresetClick = useCallback(
    (id: Exclude<PresetName, 'custom'>) => {
      const meta = PRESET_META.find((p) => p.id === id)
      if (!meta) return
      // Apply via setValue (not form.reset) so the change is tracked as
      // dirty and autosaves. reset() re-baselines defaultValues, leaving
      // isDirty false, so a preset click would never be saved. moderation is left untouched (owned by the Moderation
      // sub-tab); presets target the access matrix only.
      const opts = { shouldDirty: true } as const
      ACTIONS.forEach((a) => form.setValue(a.id, meta.tiers[a.id], opts))
      // Presets always clear segment lists — they target non-segments tiers.
      form.setValue('segments', { view: [], vote: [], comment: [], submit: [] }, opts)
      setOpenPicker(null)
    },
    [form]
  )

  const handleTierClick = useCallback(
    (actionId: ActionId, tierId: AccessTier) => {
      // Tier hierarchy: comment/vote/submit can't be more open than view.
      if (actionId !== 'view' && ACCESS_TIER_RANK[tierId] < ACCESS_TIER_RANK[values.view]) {
        return
      }
      // Workspace ceiling: anonymous is gated by the workspace-wide
      // `allowAnonymous` master switch (view is always allowed,
      // vote/comment/submit move together).
      if (
        tierId === 'anonymous' &&
        !wsAllowAnonymous &&
        ANON_CEILING_ACTIONS.includes(actionId as AnonCeilingAction)
      ) {
        return
      }

      form.setValue(actionId, tierId, { shouldDirty: true })

      // Cascade: raising view tier may force comment/vote/submit up to
      // keep the invariant rank(other) >= rank(view). Clear the bumped
      // action's segment list too — a non-'segments' tier must not carry
      // a stale allowlist (matches the workspace auto-bump effect).
      if (actionId === 'view') {
        const vRank = ACCESS_TIER_RANK[tierId]
        ;(['vote', 'comment', 'submit'] as const).forEach((a) => {
          if (ACCESS_TIER_RANK[values[a]] < vRank) {
            form.setValue(a, tierId, { shouldDirty: true })
            if (tierId !== 'segments') {
              form.setValue(`segments.${a}`, [], { shouldDirty: true })
            }
          }
        })
      }

      // Picker hint: open the segments popover for the action that lands
      // on the segments tier with an empty list.
      if (tierId === 'segments') {
        if ((values.segments[actionId] ?? []).length === 0) {
          setOpenPicker(actionId)
        }
      } else if (openPicker === actionId) {
        setOpenPicker(null)
      }
    },
    [form, openPicker, values, wsAllowAnonymous]
  )

  const handleSegsChange = useCallback(
    (actionId: ActionId, ids: string[]) => {
      form.setValue(`segments.${actionId}`, ids, { shouldDirty: true })
    },
    [form]
  )

  // `replyPolicy` is an optional key on BoardAccess (absent == 'anyone'), so
  // it may be missing from the form's defaults. Writing it explicitly on
  // toggle keeps the saved payload unambiguous in both directions.
  const handleReplyPolicyChange = useCallback(
    (authorOnly: boolean) => {
      form.setValue('replyPolicy', authorOnly ? 'author-only' : 'anyone', { shouldDirty: true })
    },
    [form]
  )

  // Changes save after a short pause, once every Segments tier has a segment.
  // Returning to the saved values leaves nothing to save, so a queued save for
  // the undone edit is dropped.
  const valuesKey = JSON.stringify(values)
  useEffect(() => {
    if (!dirty) cancel()
    else if (!segsError) queue(form.getValues())
  }, [valuesKey, dirty, segsError, form, queue, cancel])

  return (
    <form onSubmit={(e) => e.preventDefault()} className="space-y-6">
      <div className="space-y-4">
        <p className="text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.channels.boardAccess.pickPreset"
            defaultMessage="Pick a preset, or change any cell to fine-tune."
          />
        </p>

        <PresetGrid active={activePreset} onSelect={handlePresetClick} />
      </div>

      <div className="space-y-4">
        <span className="block text-sm font-semibold">
          <FormattedMessage
            id="admin.settings.channels.boardAccess.perAction"
            defaultMessage="Per-action permissions"
          />
        </span>

        <Matrix
          values={values}
          wsAllowAnonymous={wsAllowAnonymous}
          segments={segments}
          segmentsLoading={segmentsQuery.isLoading}
          openPicker={openPicker}
          onCellClick={handleTierClick}
          onOpenPicker={(id) => setOpenPicker((p) => (p === id ? null : id))}
          onClosePicker={() => setOpenPicker(null)}
          onSegsChange={handleSegsChange}
        />

        {!wsAllowAnonymous && (
          <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <GlobeAltIcon className="h-3 w-3 shrink-0" />
            <span>
              <FormattedMessage
                id="admin.settings.channels.boardAccess.anonymousOff"
                defaultMessage="Workspace policy disables the <b>Everyone</b> tier for: <b>{actions}</b>."
                values={{
                  actions: plainList(
                    intl,
                    wsBlockedActions.map((a) => intl.formatMessage(a.label))
                  ),
                  b: (chunks) => <span className="text-foreground">{chunks}</span>,
                }}
              />
            </span>
            <Link
              to="/admin/settings/security/authentication"
              search={{ tab: 'portal-access' }}
              className={`${INLINE_LINK} ms-auto whitespace-nowrap`}
            >
              <FormattedMessage
                id="admin.settings.channels.boardAccess.workspaceAccess"
                defaultMessage="Workspace access →"
              />
            </Link>
          </div>
        )}
      </div>

      <SettingRow
        label={intl.formatMessage(REPLY_POLICY_LABEL)}
        htmlFor="board-reply-policy"
        control={
          <Switch
            id="board-reply-policy"
            checked={resolveReplyPolicy(values) === 'author-only'}
            onCheckedChange={handleReplyPolicyChange}
          />
        }
      />

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <ShieldCheckIcon className="h-3 w-3" />
        <FormattedMessage
          id="admin.settings.channels.boardAccess.teamBypass"
          defaultMessage="Team members and admins always have full access. They bypass these rules."
        />
      </p>

      {segsError && (
        <p role="alert" className="text-xs text-destructive">
          <FormattedMessage
            id="admin.settings.channels.boardAccess.segmentsMissing"
            defaultMessage="Some rules use Segments but no segments are selected."
          />
        </p>
      )}
    </form>
  )
}

// ─── Preset cards row ────────────────────────────────────────────────

interface PresetGridProps {
  active: PresetName
  onSelect: (id: Exclude<PresetName, 'custom'>) => void
}

function PresetGrid({ active, onSelect }: PresetGridProps) {
  const intl = useIntl()
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {PRESET_META.map((p) => (
        <PresetCard
          key={p.id}
          active={active === p.id}
          label={intl.formatMessage(p.label)}
          description={intl.formatMessage(p.description)}
          icon={<p.icon className="h-3 w-3" />}
          onClick={() => onSelect(p.id)}
        />
      ))}
      {/* Custom is derived — not interactive. Lights up when no preset matches. */}
      <CustomStatusCard active={active === 'custom'} />
    </div>
  )
}

interface PresetCardProps {
  active: boolean
  label: string
  description: string
  icon: React.ReactNode
  onClick: () => void
}

function PresetCard({ active, label, description, icon, onClick }: PresetCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'flex flex-col items-stretch gap-1 rounded-lg border px-3 py-2.5 text-start transition-colors',
        active
          ? 'border-primary bg-primary/10'
          : 'border-border bg-muted/30 hover:bg-muted/60 cursor-pointer'
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className={active ? 'text-primary' : 'text-muted-foreground'}>{icon}</span>
        <span className={cn('text-xs font-semibold', active && 'text-primary')}>{label}</span>
        {active && <CheckIcon className="ms-auto h-3 w-3 text-primary" />}
      </div>
      <span className="text-xs leading-snug text-muted-foreground">{description}</span>
    </button>
  )
}

interface CustomStatusCardProps {
  active: boolean
}

function CustomStatusCard({ active }: CustomStatusCardProps) {
  const intl = useIntl()
  const custom = intl.formatMessage({
    id: 'admin.settings.channels.boardAccess.custom',
    defaultMessage: 'Custom',
  })
  return (
    <div
      role="status"
      aria-label={custom}
      aria-pressed={active}
      title={intl.formatMessage({
        id: 'admin.settings.channels.boardAccess.customHint',
        defaultMessage: 'Tweak any cell below to enter Custom.',
      })}
      className={cn(
        'flex cursor-default flex-col items-stretch gap-1 rounded-lg border border-dashed px-3 py-2.5 text-start transition-colors',
        active ? 'border-primary bg-primary/10' : 'border-border bg-transparent opacity-60'
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className={active ? 'text-primary' : 'text-muted-foreground'}>
          <PencilSquareIcon className="h-3 w-3" />
        </span>
        <span className={cn('text-xs font-semibold', active && 'text-primary')}>{custom}</span>
        {active && <CheckIcon className="ms-auto h-3 w-3 text-primary" />}
      </div>
      <span className="text-xs leading-snug text-muted-foreground">
        <FormattedMessage
          id="admin.settings.channels.boardAccess.customDescription"
          defaultMessage="Set when any cell deviates from a preset."
        />
      </span>
    </div>
  )
}

// ─── Matrix ──────────────────────────────────────────────────────────

interface MatrixProps {
  values: FormShape
  wsAllowAnonymous: boolean
  segments: ReadonlyArray<SegmentItem>
  segmentsLoading: boolean
  openPicker: ActionId | null
  onCellClick: (actionId: ActionId, tierId: AccessTier) => void
  onOpenPicker: (id: ActionId) => void
  onClosePicker: () => void
  onSegsChange: (actionId: ActionId, ids: string[]) => void
}

function Matrix({
  values,
  wsAllowAnonymous,
  segments,
  segmentsLoading,
  openPicker,
  onCellClick,
  onOpenPicker,
  onClosePicker,
  onSegsChange,
}: MatrixProps) {
  const intl = useIntl()
  return (
    // Mobile: the fixed 5-col grid can't crush below ~560px, so let it scroll
    // horizontally instead. The negative margin lets the scroll area bleed to
    // the card edge on phones; it resets at sm where the column has room.
    <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
      <div
        className="min-w-[560px] overflow-hidden rounded-lg border bg-muted/20"
        role="grid"
        aria-label={intl.formatMessage({
          id: 'admin.settings.channels.boardAccess.matrix',
          defaultMessage: 'Permissions matrix',
        })}
      >
        <div
          className="grid min-w-[560px] bg-muted/40 border-b text-xs text-muted-foreground"
          style={{ gridTemplateColumns: '1.5fr repeat(4, 1fr)' }}
        >
          <div className="px-4 py-2.5 font-medium">
            <FormattedMessage
              id="admin.settings.channels.boardAccess.action"
              defaultMessage="Action"
            />
          </div>
          {TIERS.map((t) => (
            <div
              key={t.id}
              className="flex flex-col items-center justify-start gap-0.5 border-s px-1 py-2.5 text-center"
            >
              <div className="flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-foreground">
                <span className="text-muted-foreground">
                  <t.icon className="h-3 w-3" />
                </span>
                {intl.formatMessage(t.label)}
              </div>
              <div className="text-xs text-muted-foreground tracking-normal">
                {intl.formatMessage(t.blurb)}
              </div>
            </div>
          ))}
        </div>

        {ACTIONS.map((action, idx) => (
          <MatrixRow
            key={action.id}
            action={action}
            values={values}
            wsAllowAnonymous={wsAllowAnonymous}
            isLast={idx === ACTIONS.length - 1}
            segments={segments}
            segmentsLoading={segmentsLoading}
            pickerOpen={openPicker === action.id}
            onCellClick={(tier) => onCellClick(action.id, tier)}
            onOpenPicker={() => onOpenPicker(action.id)}
            onClosePicker={onClosePicker}
            onSegsChange={(ids) => onSegsChange(action.id, ids)}
          />
        ))}
      </div>
    </div>
  )
}

interface MatrixRowProps {
  action: ActionMeta
  values: FormShape
  wsAllowAnonymous: boolean
  isLast: boolean
  segments: MatrixProps['segments']
  segmentsLoading: boolean
  pickerOpen: boolean
  onCellClick: (tier: AccessTier) => void
  onOpenPicker: () => void
  onClosePicker: () => void
  onSegsChange: (ids: string[]) => void
}

function MatrixRow({
  action,
  values,
  wsAllowAnonymous,
  isLast,
  segments,
  segmentsLoading,
  pickerOpen,
  onCellClick,
  onOpenPicker,
  onClosePicker,
  onSegsChange,
}: MatrixRowProps) {
  const intl = useIntl()
  const segCellRef = useRef<HTMLButtonElement | null>(null)
  const selectedTier = values[action.id]
  const segIds = values.segments[action.id]
  const reach = useMemo(
    () => segments.filter((s) => segIds.includes(s.id)).reduce((a, s) => a + s.count, 0),
    [segments, segIds]
  )
  const isEmptySegments = selectedTier === 'segments' && segIds.length === 0
  const minRank = action.id === 'view' ? 0 : ACCESS_TIER_RANK[values.view]

  return (
    <div
      className={cn('relative grid min-w-[560px] border-b', isLast && 'border-b-0')}
      style={{ gridTemplateColumns: '1.5fr repeat(4, 1fr)' }}
      role="row"
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
          <action.icon className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-medium">{intl.formatMessage(action.label)}</div>
          <div className="text-xs text-muted-foreground">{intl.formatMessage(action.sub)}</div>
        </div>
      </div>

      {TIERS.map((tier) => {
        const isSelected = selectedTier === tier.id
        const hierarchyBlocked = ACCESS_TIER_RANK[tier.id] < minRank
        // Workspace ceiling: vote/comment/submit's `anonymous` cell moves
        // as a single unit, gated by the workspace allowAnonymous switch.
        // View has no ceiling.
        const isAnonCeilingAction = ANON_CEILING_ACTIONS.includes(action.id as AnonCeilingAction)
        const wsBlocked = tier.id === 'anonymous' && isAnonCeilingAction && !wsAllowAnonymous
        const disabled = hierarchyBlocked || wsBlocked
        const isSegmentsCell = tier.id === 'segments'

        const viewTier = TIERS.find((x) => ACCESS_TIER_RANK[x.id] === minRank)
        const tooltip = wsBlocked
          ? intl.formatMessage({
              id: 'admin.settings.channels.boardAccess.anonymousOffTooltip',
              defaultMessage:
                'Anonymous interaction is disabled workspace-wide. Manage in Access & Security → Portal access.',
            })
          : hierarchyBlocked
            ? intl.formatMessage(
                {
                  id: 'admin.settings.channels.boardAccess.moreOpenThanView',
                  defaultMessage: "Can't be more open than View ({tier}).",
                },
                { tier: viewTier ? intl.formatMessage(viewTier.label) : '' }
              )
            : undefined

        const disabledStyle: CSSProperties = disabled
          ? {
              background:
                'repeating-linear-gradient(135deg, transparent 0 6px, rgba(255,255,255,0.02) 6px 7px)',
            }
          : {}

        const BlockIcon = wsBlocked ? GlobeAltIcon : LockClosedIcon

        return (
          <button
            key={tier.id}
            type="button"
            ref={isSegmentsCell ? segCellRef : null}
            title={tooltip}
            onClick={() => {
              if (disabled) return
              if (isSegmentsCell && isSelected) {
                onOpenPicker()
              } else {
                onCellClick(tier.id)
              }
            }}
            disabled={disabled}
            aria-label={intl.formatMessage(
              {
                id: 'admin.settings.channels.boardAccess.cellLabel',
                defaultMessage: '{action}: {tier}',
              },
              { action: intl.formatMessage(action.label), tier: intl.formatMessage(tier.label) }
            )}
            aria-pressed={isSelected}
            data-disabled-reason={
              wsBlocked ? 'workspace' : hierarchyBlocked ? 'hierarchy' : undefined
            }
            className={cn(
              'flex min-h-[58px] items-center justify-center border-s px-2 py-3 transition-colors',
              !disabled && 'cursor-pointer',
              disabled && 'cursor-not-allowed opacity-40',
              !disabled && isSelected && !isEmptySegments && 'bg-primary/10',
              !disabled && isSelected && isEmptySegments && 'bg-destructive/10',
              !disabled && !isSelected && 'hover:bg-muted/40'
            )}
            style={disabledStyle}
          >
            {isSegmentsCell && isSelected && !disabled ? (
              <SegmentCellPreview
                empty={isEmptySegments}
                selected={segments.filter((s) => segIds.includes(s.id))}
                reach={reach}
              />
            ) : (
              <span
                className={cn(
                  'inline-flex h-4 w-4 items-center justify-center rounded-full border-2',
                  isSelected && !disabled
                    ? 'border-primary bg-transparent'
                    : 'border-border bg-background'
                )}
              >
                {isSelected && !disabled && (
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                )}
                {disabled && <BlockIcon className="h-2.5 w-2.5 text-muted-foreground" />}
              </span>
            )}
          </button>
        )
      })}

      {pickerOpen && (
        <SegmentPicker
          anchorRef={segCellRef}
          allSegments={segments}
          loading={segmentsLoading}
          selected={segIds}
          onChange={onSegsChange}
          onClose={onClosePicker}
        />
      )}
    </div>
  )
}

// ─── In-cell preview when a row picks 'segments' ─────────────────────

interface SegmentCellPreviewProps {
  empty: boolean
  selected: ReadonlyArray<{ id: string; name: string }>
  reach: number
}

function SegmentCellPreview({ empty, selected, reach }: SegmentCellPreviewProps) {
  if (empty) {
    return (
      <span className="flex flex-col items-center gap-0.5 text-xs font-medium text-destructive">
        <InformationCircleIcon className="h-3 w-3" />
        <FormattedMessage
          id="admin.settings.channels.boardAccess.pickSegments"
          defaultMessage="Pick segments"
        />
      </span>
    )
  }
  const first = selected[0]
  const extra = selected.length - 1
  return (
    <span className="flex w-full min-w-0 flex-col items-center gap-0.5 px-1 text-center">
      <span className="flex w-full min-w-0 items-center justify-center gap-1">
        <span className="min-w-0 truncate text-sm font-medium text-primary">{first?.name}</span>
        {extra > 0 && (
          <span className="shrink-0 rounded border border-primary/30 bg-primary/10 px-1 text-xs font-semibold leading-4 text-primary">
            +{extra}
          </span>
        )}
        <ChevronDownIcon className="h-2.5 w-2.5 shrink-0 text-primary/70" />
      </span>
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <UsersIcon className="h-2.5 w-2.5" />
        <span className="font-mono tabular-nums">≈ {reach}</span>
      </span>
    </span>
  )
}

// ─── Inline popover combobox ─────────────────────────────────────────

interface SegmentPickerProps {
  anchorRef: React.RefObject<HTMLElement | null>
  allSegments: MatrixProps['segments']
  loading: boolean
  selected: readonly string[]
  onChange: (ids: string[]) => void
  onClose: () => void
}

function SegmentPicker({
  anchorRef,
  allSegments,
  loading,
  selected,
  onChange,
  onClose,
}: SegmentPickerProps) {
  const intl = useIntl()
  const [search, setSearch] = useState('')
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useLayoutEffect(() => {
    if (!anchorRef.current) return
    const r = anchorRef.current.getBoundingClientRect()
    // Clamp the popover so it never exceeds the viewport on a narrow phone.
    const width = Math.min(320, window.innerWidth - 16)
    setPos({ top: r.bottom + 4, left: Math.max(8, r.right - width), width })
  }, [anchorRef])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (popRef.current?.contains(target)) return
      if (anchorRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [anchorRef, onClose])

  if (!pos) return null

  const q = search.trim().toLowerCase()
  const filtered = q ? allSegments.filter((s) => s.name.toLowerCase().includes(q)) : allSegments
  const totalReach = allSegments
    .filter((s) => selected.includes(s.id))
    .reduce((a, s) => a + s.count, 0)

  const toggle = (id: string) => {
    if (selected.includes(id)) onChange(selected.filter((x) => x !== id))
    else onChange([...selected, id])
  }

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={intl.formatMessage({
        id: 'admin.settings.channels.boardAccess.pickSegments',
        defaultMessage: 'Pick segments',
      })}
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        width: pos.width,
        maxWidth: 'calc(100vw - 16px)',
        zIndex: 200,
      }}
      className="overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-xl"
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <MagnifyingGlassIcon className="h-3 w-3 text-muted-foreground" />
        <input
          ref={inputRef}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.settings.channels.boardAccess.searchOrCreate',
            defaultMessage: 'Search or create…',
          })}
          aria-label={intl.formatMessage({
            id: 'admin.settings.channels.boardAccess.searchSegments',
            defaultMessage: 'Search segments',
          })}
          className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {selected.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            <FormattedMessage
              id="admin.settings.channels.boardAccess.clear"
              defaultMessage="Clear"
            />
          </button>
        )}
      </div>

      <div className="max-h-[280px] overflow-y-auto p-1">
        {loading && (
          <div className="px-3 py-4 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.channels.boardAccess.loadingSegments"
              defaultMessage="Loading segments…"
            />
          </div>
        )}
        {!loading &&
          filtered.map((s) => {
            const on = selected.includes(s.id)
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => toggle(s.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-start transition-colors',
                  on ? 'bg-muted/60' : 'hover:bg-muted/40'
                )}
              >
                <Checkbox checked={on} aria-hidden tabIndex={-1} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{s.name}</div>
                  {s.description && (
                    <div className="truncate text-xs text-muted-foreground">{s.description}</div>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground">
                  <UsersIcon className="h-2.5 w-2.5" />
                  {s.count}
                </span>
              </button>
            )
          })}
        {!loading && filtered.length === 0 && (
          <Link
            to="/admin/users"
            className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-3 text-xs text-foreground hover:bg-muted"
          >
            <PlusIcon className="h-3 w-3" />
            <span>
              <FormattedMessage
                id="admin.settings.channels.boardAccess.createSegment"
                defaultMessage={'Create segment <b>"{name}"</b>'}
                values={{
                  name:
                    search ||
                    intl.formatMessage({
                      id: 'admin.settings.channels.boardAccess.newSegment',
                      defaultMessage: 'new',
                    }),
                  b: (chunks) => (
                    <span className="font-medium text-primary" dir="auto">
                      {chunks}
                    </span>
                  ),
                }}
              />
            </span>
          </Link>
        )}
      </div>

      <div className="flex items-center justify-between border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <UsersIcon className="h-2.5 w-2.5" />
          <span>
            <FormattedMessage
              id="admin.settings.channels.boardAccess.reach"
              defaultMessage="Reach:"
            />
          </span>
          <span className="font-mono font-medium text-foreground">≈ {totalReach}</span>
          <span className="opacity-50">·</span>
          <span>
            <FormattedMessage
              id="admin.settings.channels.boardAccess.selectedCount"
              defaultMessage="{selected, number}/{total, number} selected"
              values={{ selected: selected.length, total: allSegments.length }}
            />
          </span>
        </span>
        <Link to="/admin/users" className={INLINE_LINK}>
          <FormattedMessage
            id="admin.settings.channels.boardAccess.manage"
            defaultMessage="Manage →"
          />
        </Link>
      </div>
    </div>,
    document.body
  )
}
