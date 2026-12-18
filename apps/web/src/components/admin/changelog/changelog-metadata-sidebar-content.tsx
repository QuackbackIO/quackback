import type { ReactNode } from 'react'
import { CHANGELOG_STATUS_LABELS } from './changelog-status-labels'
import { FormattedMessage, useIntl } from 'react-intl'
import { useId, useRef, useState } from 'react'
import { LocalDate } from '@/components/ui/local-date'
import {
  DocumentTextIcon,
  PlusIcon,
  MagnifyingGlassIcon,
  ChevronUpIcon,
  UserIcon,
  UsersIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline'
import { CheckIcon } from '@heroicons/react/24/solid'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Checkbox } from '@/components/ui/checkbox'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@/components/ui/radio-group'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { useQuery } from '@tanstack/react-query'
import { searchShippedPostsFn } from '@/lib/server/functions/changelog'
import { TimeAgo } from '@/components/ui/time-ago'
import {
  SidebarRow,
  StatusSelect,
  VoteCount,
  ListItemRemoveButton,
  type StatusOption,
} from '@/components/shared/sidebar-primitives'
import { ChangelogCategorySelect } from './changelog-category-select'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { listSegmentsFn } from '@/lib/server/functions/admin'
import { changelogSettingsQueries } from '@/lib/client/queries/changelog'
import { useImageUpload } from '@/lib/client/hooks/use-image-upload'
import { cn, tomorrowAt } from '@/lib/shared/utils'
import type { PostId, ChangelogCategoryId, SegmentId } from '@quackback/ids'
import type { PublishState } from '@/lib/shared/schemas/changelog'
import {
  TagIcon,
  EnvelopeIcon,
  PhotoIcon,
  XMarkIcon,
  SpeakerWaveIcon,
} from '@heroicons/react/24/outline'

export interface ChangelogMetadataSidebarContentProps {
  publishState: PublishState
  onPublishStateChange: (state: PublishState) => void
  linkedPostIds: PostId[]
  onLinkedPostsChange: (postIds: PostId[]) => void
  categoryIds: ChangelogCategoryId[]
  onCategoriesChange: (categoryIds: ChangelogCategoryId[]) => void
  notify: boolean
  onNotifyChange: (notify: boolean) => void
  /** Publish-notification targeting; empty = notify every subscriber. */
  segmentIds?: SegmentId[]
  onSegmentIdsChange?: (segmentIds: SegmentId[]) => void
  authorName?: string | null
  publishedAt?: string | null
  displayDateValue?: Date
  onDisplayDateChange?: (value: Date | undefined) => void
  onDisplayDateClear?: () => void
  featuredImageUrl?: string | null
  onFeaturedImageChange?: (url: string | null) => void
  /** How the widget shows new updates on its launcher: under Card the entry
   *  picks Card or Dot for itself, under Dot it shows as Dot, and with no
   *  launcher updates (null) nothing shows. */
  launcherUpdates?: 'card' | 'dot' | null
  /** Whether the What's new card above the launcher may announce this entry. */
  announceOnLauncher?: boolean
  onAnnounceOnLauncherChange?: (announce: boolean) => void
  /** Who the email reaches, by language, under the send switch while it is on. */
  emailAudience?: ReactNode
}

/** The widget settings' own names for the two launcher choices. */
const LAUNCHER_CHOICES = [
  {
    value: 'card',
    label: { id: 'settings.widget.launcher.updates.card', defaultMessage: 'Card' },
  },
  {
    value: 'dot',
    label: { id: 'settings.widget.launcher.updates.dot', defaultMessage: 'Dot' },
  },
] as const

const PUBLISH_DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }

const PUBLISH_STATUS_COLORS = [
  ['draft', '#94a3b8'], // slate-400
  ['scheduled', '#f59e0b'], // amber-500
  ['published', '#22c55e'], // green-500
] as const

export function ChangelogMetadataSidebarContent({
  publishState,
  onPublishStateChange,
  linkedPostIds,
  onLinkedPostsChange,
  categoryIds,
  onCategoriesChange,
  notify,
  onNotifyChange,
  segmentIds = [],
  onSegmentIdsChange = () => {},
  authorName,
  publishedAt,
  displayDateValue,
  onDisplayDateChange = () => {},
  onDisplayDateClear = () => {},
  featuredImageUrl = null,
  onFeaturedImageChange = () => {},
  launcherUpdates = null,
  announceOnLauncher = true,
  onAnnounceOnLauncherChange = () => {},
  emailAudience,
}: ChangelogMetadataSidebarContentProps) {
  const intl = useIntl()
  const publishStatusOptions: StatusOption[] = PUBLISH_STATUS_COLORS.map(([value, color]) => ({
    value,
    label: intl.formatMessage(CHANGELOG_STATUS_LABELS[value]),
    color,
  }))
  const [postsOpen, setPostsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Rendered in the desktop sidebar and the mobile sheet at once.
  const announceId = useId()
  const { upload: uploadFeaturedImage } = useImageUpload({ prefix: 'changelog' })
  const [featuredImageUploading, setFeaturedImageUploading] = useState(false)

  const handleFeaturedImageFile = async (file: File | undefined) => {
    if (!file) return
    setFeaturedImageUploading(true)
    try {
      onFeaturedImageChange(await uploadFeaturedImage(file))
    } finally {
      setFeaturedImageUploading(false)
    }
  }

  // Emails-disabled workspace kill switch — the "Send email to
  // subscribers" checkbox is meaningless (and hidden) when nothing can send.
  const { data: changelogSettings } = useQuery(changelogSettingsQueries.get())
  const emailsDisabled = changelogSettings?.emailsDisabled ?? false
  const willSendEmail = publishState.type === 'published' || publishState.type === 'scheduled'

  // Segments for the publish-notification targeting picker.
  const segmentsQuery = useQuery({
    queryKey: ['admin', 'segments'] as const,
    queryFn: () => listSegmentsFn(),
    staleTime: 60_000,
  })
  const segments = (segmentsQuery.data ?? []).map((s) => ({ id: s.id, name: s.name }))

  // Default scheduled time to tomorrow at 9am
  const [scheduledDateTime, setScheduledDateTime] = useState<Date>(() => {
    if (publishState.type === 'scheduled') {
      return publishState.publishAt
    }
    return tomorrowAt(9)
  })

  // The day the entry went out, in the viewer's zone once hydrated.
  const publishDay =
    publishedAt ??
    (publishState.type === 'published' ? (publishState.publishAt ?? new Date()) : null)
  const displayPlaceholder =
    publishDay != null ? (
      <LocalDate date={publishDay} options={PUBLISH_DAY} />
    ) : (
      intl.formatMessage({ id: 'admin.changelog.sidebar.pickDate', defaultMessage: 'Pick a date' })
    )

  // Search shipped posts
  const { data: posts = [], isLoading: postsLoading } = useQuery({
    queryKey: ['shipped-posts', search],
    queryFn: () => searchShippedPostsFn({ data: { query: search || undefined, limit: 30 } }),
    staleTime: 30 * 1000,
  })

  // Get selected post details
  const selectedPosts = posts.filter((p) => linkedPostIds.includes(p.id))

  const handleStatusChange = (value: string) => {
    const type = value as 'draft' | 'scheduled' | 'published'
    if (type === 'draft') {
      onPublishStateChange({ type: 'draft' })
    } else if (type === 'scheduled') {
      onPublishStateChange({ type: 'scheduled', publishAt: new Date(scheduledDateTime) })
    } else {
      onPublishStateChange({ type: 'published' })
    }
  }

  const handleDateTimeChange = (date: Date | undefined) => {
    if (date) {
      setScheduledDateTime(date)
      if (publishState.type === 'scheduled') {
        onPublishStateChange({ type: 'scheduled', publishAt: date })
      }
    }
  }

  const handleDisplayDateChange = (date: Date | undefined) => {
    if (date) {
      onDisplayDateChange(date)
    }
  }

  const handleTogglePost = (postId: PostId) => {
    if (linkedPostIds.includes(postId)) {
      onLinkedPostsChange(linkedPostIds.filter((id) => id !== postId))
    } else {
      onLinkedPostsChange([...linkedPostIds, postId])
    }
  }

  const handleRemovePost = (postId: PostId) => {
    onLinkedPostsChange(linkedPostIds.filter((id) => id !== postId))
  }

  return (
    <div className="space-y-5">
      {/* Status - uses shared StatusSelect component */}
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          <FormattedMessage id="admin.changelog.sidebar.status" defaultMessage="Status" />
        </span>
        <StatusSelect
          value={publishState.type}
          options={publishStatusOptions}
          onChange={handleStatusChange}
        />
      </div>

      {/* Author */}
      {authorName && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <UserIcon className="h-4 w-4" />
            <span>
              <FormattedMessage id="admin.changelog.sidebar.author" defaultMessage="Author" />
            </span>
          </div>
          <span dir="auto" className="text-sm font-medium text-foreground">
            {authorName}
          </span>
        </div>
      )}

      {/* Schedule Date - only show when scheduled */}
      {publishState.type === 'scheduled' && (
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">
            <FormattedMessage id="admin.changelog.sidebar.schedule" defaultMessage="Schedule" />
          </span>
          <DateTimePicker
            value={scheduledDateTime}
            onChange={handleDateTimeChange}
            minDate={new Date()}
            className="h-7 text-xs"
          />
        </div>
      )}

      {/* Published date shown on the public changelog - only when published */}
      {publishState.type === 'published' && (
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span className="flex items-center gap-1 text-sm text-muted-foreground shrink-0">
            <FormattedMessage
              id="admin.changelog.sidebar.publishedDate"
              defaultMessage="Published date"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <InformationCircleIcon className="h-3.5 w-3.5 text-muted-foreground/60" />
              </TooltipTrigger>
              <TooltipContent className="max-w-[15rem]">
                <p>
                  <FormattedMessage
                    id="admin.changelog.sidebar.publishedDateHint"
                    defaultMessage="The date shown on your public changelog. Changing it won't send notifications."
                  />
                </p>
              </TooltipContent>
            </Tooltip>
          </span>
          <DateTimePicker
            value={displayDateValue}
            onChange={handleDisplayDateChange}
            onClear={displayDateValue !== undefined ? onDisplayDateClear : undefined}
            maxDate={new Date()}
            dateOnly
            placeholder={displayPlaceholder}
            className="h-7 min-w-0 max-w-[11rem] text-xs"
          />
        </div>
      )}

      {/* Send email to subscribers - shown whenever this save will publish or
          schedule (both paths dispatch through notifyChangelogPublished).
          Unchecked stamps notifiedAt without sending. */}
      {willSendEmail && !emailsDisabled && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <EnvelopeIcon className="h-4 w-4" />
            <FormattedMessage
              id="admin.changelog.sidebar.sendEmailToSubscribers"
              defaultMessage="Send email to subscribers"
            />
          </span>
          <Checkbox
            checked={notify}
            onCheckedChange={(checked) => onNotifyChange(checked === true)}
          />
        </div>
      )}
      {willSendEmail && !emailsDisabled && notify && emailAudience}

      {/* On the launcher: the entry's say in the widget's What's new card.
          Under Dot every entry only marks the launcher, so the row is
          read-only. Dot still counts the update as unread in the widget. */}
      {launcherUpdates === 'dot' && (
        <SidebarRow
          icon={<SpeakerWaveIcon className="h-4 w-4" />}
          label={intl.formatMessage({
            id: 'admin.changelog.sidebar.onTheLauncher',
            defaultMessage: 'On the launcher',
          })}
        >
          <span className="text-sm text-foreground">
            {intl.formatMessage({
              id: 'settings.widget.launcher.updates.dot',
              defaultMessage: 'Dot',
            })}
          </span>
        </SidebarRow>
      )}
      {launcherUpdates === 'card' && (
        <div className="space-y-2">
          <span id={announceId} className="flex items-center gap-2 text-sm text-muted-foreground">
            <SpeakerWaveIcon className="h-4 w-4" />
            <FormattedMessage
              id="admin.changelog.sidebar.onTheLauncher"
              defaultMessage="On the launcher"
            />
          </span>
          <RadioGroup
            aria-labelledby={announceId}
            aria-describedby={`${announceId}-help`}
            value={announceOnLauncher ? 'card' : 'dot'}
            onValueChange={(next) => onAnnounceOnLauncherChange(next === 'card')}
            className="grid-cols-2 gap-0.5 rounded-lg border border-border p-0.5"
          >
            {LAUNCHER_CHOICES.map((choice) => (
              <Radio.Root
                key={choice.value}
                value={choice.value}
                className="flex h-7 cursor-pointer items-center justify-center rounded-md text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-muted data-checked:text-foreground"
              >
                {intl.formatMessage(choice.label)}
              </Radio.Root>
            ))}
          </RadioGroup>
          <p id={`${announceId}-help`} className="text-xs text-muted-foreground">
            {announceOnLauncher
              ? intl.formatMessage({
                  id: 'admin.changelog.sidebar.launcherCardHelp',
                  defaultMessage: 'Shown above the launcher until opened or dismissed.',
                })
              : intl.formatMessage({
                  id: 'admin.changelog.sidebar.launcherDotHelp',
                  defaultMessage: 'Marks the launcher, no card.',
                })}
          </p>
        </div>
      )}

      {/* Notify segments — restricts the publish fan-out (email + in-app) to
          members of the selected segments. Empty = every subscriber. */}
      {willSendEmail && segments.length > 0 && (
        <div className="space-y-2">
          <SidebarRow
            icon={<UsersIcon className="h-4 w-4" />}
            label={intl.formatMessage({
              id: 'admin.changelog.sidebar.notifySegments',
              defaultMessage: 'Notify segments',
            })}
          >
            {null}
          </SidebarRow>
          <p className="text-xs text-muted-foreground ps-6">
            <FormattedMessage
              id="admin.changelog.sidebar.leaveEmptyToNotify"
              defaultMessage="Leave empty to notify every subscriber."
            />
          </p>
          <SegmentMultiSelect
            segments={segments}
            value={segmentIds}
            onChange={(next) => onSegmentIdsChange(next as SegmentId[])}
            ariaLabel={intl.formatMessage({
              id: 'admin.changelog.sidebar.notifySegmentsLabel',
              defaultMessage: 'Changelog notify segments',
            })}
          />
        </div>
      )}

      {/* Labels (categories) */}
      <div className="space-y-2">
        <SidebarRow
          icon={<TagIcon className="h-4 w-4" />}
          label={intl.formatMessage({
            id: 'admin.changelog.sidebar.labels',
            defaultMessage: 'Labels',
          })}
        >
          {null}
        </SidebarRow>
        <ChangelogCategorySelect value={categoryIds} onChange={onCategoriesChange} />
      </div>

      {/* Featured image — hero rendered atop the public entry detail page */}
      <div className="space-y-2">
        <SidebarRow
          icon={<PhotoIcon className="h-4 w-4" />}
          label={intl.formatMessage({
            id: 'admin.changelog.sidebar.featuredImage',
            defaultMessage: 'Featured image',
          })}
        >
          <button
            type="button"
            disabled={featuredImageUploading}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              'inline-flex items-center gap-0.5 px-1.5 py-0.5',
              'rounded-md text-[11px] font-medium',
              'text-muted-foreground/70 hover:text-muted-foreground',
              'border border-dashed border-border/60 hover:border-border',
              'hover:bg-muted/40',
              'transition-all duration-150',
              featuredImageUploading && 'opacity-50 pointer-events-none'
            )}
          >
            <PlusIcon className="h-2.5 w-2.5" />
            {featuredImageUploading
              ? intl.formatMessage({
                  id: 'admin.changelog.sidebar.uploading',
                  defaultMessage: 'Uploading…',
                })
              : featuredImageUrl
                ? intl.formatMessage({
                    id: 'admin.changelog.sidebar.replace',
                    defaultMessage: 'Replace',
                  })
                : intl.formatMessage({ id: 'admin.changelog.sidebar.add', defaultMessage: 'Add' })}
          </button>
        </SidebarRow>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          className="hidden"
          onChange={(e) => {
            void handleFeaturedImageFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {featuredImageUrl ? (
          <div className="relative group">
            <img
              src={featuredImageUrl}
              alt={intl.formatMessage({
                id: 'admin.changelog.sidebar.featuredImagePreview',
                defaultMessage: 'Featured image preview',
              })}
              className="w-full rounded-md border border-border/50 object-cover aspect-[2/1]"
            />
            <button
              type="button"
              onClick={() => onFeaturedImageChange(null)}
              aria-label={intl.formatMessage({
                id: 'admin.changelog.sidebar.removeFeaturedImage',
                defaultMessage: 'Remove featured image',
              })}
              className="absolute top-1.5 end-1.5 rounded-full bg-background/80 border border-border/60 p-1 text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <XMarkIcon className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground/60 italic ps-6">
            <FormattedMessage
              id="admin.changelog.sidebar.noFeaturedImage"
              defaultMessage="No featured image"
            />
          </p>
        )}
      </div>

      {/* Linked posts - single unified section */}
      <div className="space-y-2">
        <SidebarRow
          icon={<DocumentTextIcon className="h-4 w-4" />}
          label={intl.formatMessage({
            id: 'admin.changelog.sidebar.linkedPosts',
            defaultMessage: 'Linked posts',
          })}
        >
          <Popover open={postsOpen} onOpenChange={setPostsOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  'inline-flex items-center gap-0.5 px-1.5 py-0.5',
                  'rounded-md text-[11px] font-medium',
                  'text-muted-foreground/70 hover:text-muted-foreground',
                  'border border-dashed border-border/60 hover:border-border',
                  'hover:bg-muted/40',
                  'transition-all duration-150'
                )}
              >
                <PlusIcon className="h-2.5 w-2.5" />
                <FormattedMessage id="admin.changelog.sidebar.add" defaultMessage="Add" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-0" align="end" sideOffset={4}>
              <div className="flex items-center border-b px-3">
                <MagnifyingGlassIcon className="me-2 h-4 w-4 shrink-0 opacity-50" />
                <input
                  placeholder={intl.formatMessage({
                    id: 'admin.changelog.sidebar.searchShippedPosts',
                    defaultMessage: 'Search shipped posts…',
                  })}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="flex h-9 w-full border-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-0"
                />
              </div>
              <ScrollArea className="h-[250px]">
                <div className="p-1">
                  {postsLoading ? (
                    <div className="py-6 text-center text-sm text-muted-foreground">
                      <FormattedMessage
                        id="admin.changelog.sidebar.loading"
                        defaultMessage="Loading…"
                      />
                    </div>
                  ) : posts.length === 0 ? (
                    <div className="py-6 text-center text-sm text-muted-foreground">
                      {search
                        ? intl.formatMessage({
                            id: 'admin.changelog.sidebar.noShippedPostsFound',
                            defaultMessage: 'No shipped posts found.',
                          })
                        : intl.formatMessage({
                            id: 'admin.changelog.sidebar.noShippedPostsYet',
                            defaultMessage: 'No shipped posts yet.',
                          })}
                    </div>
                  ) : (
                    posts.map((post) => {
                      const isSelected = linkedPostIds.includes(post.id)
                      return (
                        <div
                          key={post.id}
                          onClick={() => handleTogglePost(post.id)}
                          className={cn(
                            'relative flex items-start gap-2.5 cursor-pointer select-none rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground',
                            isSelected && 'bg-accent/50'
                          )}
                        >
                          <Checkbox checked={isSelected} className="mt-0.5" />
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-xs truncate">{post.title}</div>
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span className="flex items-center gap-0.5">
                                <ChevronUpIcon className="h-2.5 w-2.5" />
                                {post.voteCount}
                              </span>
                              <span>·</span>
                              <span>{post.boardSlug}</span>
                            </div>
                          </div>
                          {isSelected && (
                            <CheckIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        </SidebarRow>

        {/* Selected posts as cards */}
        {selectedPosts.length > 0 ? (
          <div className="space-y-1.5">
            {selectedPosts.map((post) => (
              <div
                key={post.id}
                className="group relative flex items-start gap-2 rounded-md border border-border/40 bg-muted/40 p-2"
              >
                <VoteCount count={post.voteCount} />
                <div className="min-w-0 flex-1 pe-5">
                  <p dir="auto" className="truncate text-xs font-medium leading-snug">
                    {post.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {post.authorName ? (
                      <span dir="auto">{post.authorName}</span>
                    ) : (
                      intl.formatMessage({
                        id: 'admin.changelog.sidebar.anonymous',
                        defaultMessage: 'Anonymous',
                      })
                    )}
                    <span className="px-1 text-muted-foreground/50">·</span>
                    <span dir="auto">{post.boardSlug}</span>
                    <span className="px-1 text-muted-foreground/50">·</span>
                    <TimeAgo date={post.createdAt} />
                  </p>
                </div>
                <div className="absolute end-1 top-1 opacity-0 transition-opacity group-hover:opacity-100">
                  <ListItemRemoveButton
                    onClick={() => handleRemovePost(post.id)}
                    label={intl.formatMessage(
                      {
                        id: 'admin.changelog.sidebar.removePost',
                        defaultMessage: 'Remove {title}',
                      },
                      { title: post.title }
                    )}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground/60 italic ps-6">
            <FormattedMessage
              id="admin.changelog.sidebar.noPostsLinkedYet"
              defaultMessage="No posts linked yet"
            />
          </p>
        )}
      </div>
    </div>
  )
}
