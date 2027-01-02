import { useRouter, useHydrated, Link } from '@tanstack/react-router'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useState, useTransition, useMemo, useCallback, useRef, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useTheme } from 'next-themes'
import {
  SparklesIcon,
  TrashIcon,
  ArrowRightIcon,
  PhotoIcon,
  MoonIcon as MoonSolidIcon,
} from '@heroicons/react/24/solid'
import { MoonIcon } from '@heroicons/react/24/outline'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/shared/utils'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { StateBadge } from '@/components/shared/state-badge'
import { SettingsList, SettingsListRow, RowIcon } from '@/components/admin/settings/settings-list'
import {
  WidgetConnectionRow,
  type WidgetConnectionStatus,
} from '@/components/admin/settings/widget/widget-connection-row'
import { HomeCardsList } from '@/components/admin/settings/widget/home-cards-list'
import {
  WidgetPreview,
  type PreviewPalette,
} from '@/components/admin/settings/widget/widget-preview'
import { LauncherCard } from '@/components/admin/settings/widget/launcher-card'
import {
  buildPreviewScene,
  type LauncherUpdates,
  type PreviewMoment,
  type ReplyAlerts,
} from '@/components/admin/settings/widget/preview-scene'
import {
  previewThemes,
  resolvePreviewTheme,
  type PreviewTheme,
} from '@/components/admin/settings/widget/preview-theme'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { settingsQueries } from '@/lib/client/queries/settings'
import { adminQueries } from '@/lib/client/queries/admin'
import {
  useUpdateWidgetConfig,
  useUploadWidgetHeroImage,
  useDeleteWidgetHeroImage,
} from '@/lib/client/mutations/settings'
import type { FeatureFlags, WidgetHomeCard, WidgetHomeConfig } from '@/lib/shared/types/settings'
import { widgetInstallPresence } from '@/lib/shared/widget/widget-origin'
import { DEFAULT_WIDGET_HOME_CARDS } from '@/lib/shared/types/settings'
import { WIDGET_HERO_PATTERNS, heroBackdropStyle } from '@/lib/shared/widget/hero-style'
import { ColorPickerGrid, ColorHexInput } from '@/components/shared/color-picker'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { useAdminBoards } from '@/lib/client/hooks/use-admin-catalogues'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'

export function WidgetSettingsPage() {
  const widgetConfigQuery = useSuspenseQuery(settingsQueries.widgetConfig())
  const boardsQuery = useAdminBoards()
  // The install status the page was delivered with stays fresh for a few
  // seconds, so a hydration that takes a moment does not fetch it again. It is
  // served only with member.view; without it the card shows no install badge.
  const onboardingQuery = useQuery({
    ...adminQueries.onboardingStatus(),
    staleTime: 5_000,
    enabled: usePermission(PERMISSIONS.MEMBER_VIEW),
  })
  const settings = useWorkspaceSettings()

  const flags = settings?.featureFlags as FeatureFlags | undefined
  const config = widgetConfigQuery.data

  const helpCenterFlagEnabled = flags?.helpCenter ?? false
  const supportInboxFlagEnabled = flags?.supportInbox ?? false
  const feedbackFlagEnabled = flags?.feedback ?? true
  const changelogFlagEnabled = flags?.changelog ?? true
  const supportTicketsFlagEnabled = flags?.supportTickets ?? false

  // Lifted editor state: position drives the preview's launcher chrome.
  const [position, setPosition] = useState<'bottom-right' | 'bottom-left'>(
    (config.position as 'bottom-right' | 'bottom-left') ?? 'bottom-right'
  )
  // Draft label: mirrors into the preview live; persisted on blur.
  const [launcherLabel, setLauncherLabel] = useState(config.launcherLabel ?? '')
  const [launcherGreeting, setLauncherGreeting] = useState(config.launcherGreeting ?? '')
  const [homeDraft, setHomeDraft] = useState<WidgetHomeConfig>(config.home ?? {})
  const homeControls = useRef<HTMLDivElement>(null)
  // Update only the samples. The admin buttons and selection rings keep
  // their own theme, and loading the iframe does not repaint every form.
  const showPalette = useCallback(({ primary, background }: PreviewPalette) => {
    const style = homeControls.current?.style
    style?.setProperty('--widget-hero-primary', primary)
    style?.setProperty('--widget-hero-background', background)
  }, [])
  const [replyAlerts, setReplyAlerts] = useState<ReplyAlerts>(
    config.messenger?.replyAlerts ?? 'preview'
  )
  const [updates, setUpdates] = useState<LauncherUpdates>(
    config.changelog?.announceOnLauncher === true ? 'card' : 'dot'
  )
  const changelogTabOn = config.tabs?.changelog ?? true

  // The preview follows what is being edited: open as the visitor sees it
  // after a click, or closed with one moment above the launcher. `replay`
  // makes picking a moment again show it again, after a card in the preview
  // was dismissed.
  const [previewOpen, setPreviewOpen] = useState(true)
  const [focus, setFocus] = useState<{ moment: PreviewMoment; replay: number }>({
    moment: 'greeting',
    replay: 0,
  })
  const moments: PreviewMoment[] = [
    'greeting',
    ...(supportInboxFlagEnabled ? (['reply'] as const) : []),
    ...(changelogFlagEnabled && changelogTabOn ? (['update'] as const) : []),
  ]
  const moment = moments.includes(focus.moment) ? focus.moment : 'greeting'
  const focusMoment = (next: PreviewMoment) => {
    setPreviewOpen(false)
    setFocus((current) => ({ moment: next, replay: current.replay + 1 }))
  }
  const closePreview = () => setPreviewOpen(false)
  // Cards that change the open widget show it open while they are edited.
  const openPreview = () => setPreviewOpen(true)

  // The preview iframe shows the persisted config; remount it whenever a save
  // lands. Keyed on content (not dataUpdatedAt) so refetches that return
  // identical data don't cause gratuitous reloads.
  const previewRefreshKey = useMemo(() => JSON.stringify(config), [config])

  return (
    <SettingsPage page="/admin/settings/widget" width="wide">
      {/* Full-screen editor: controls left, live preview right (sticky). */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(360px,440px)_minmax(0,1fr)] gap-6 items-start">
        <div className="space-y-4 min-w-0">
          <VisibilityCard initialEnabled={config.enabled} status={onboardingQuery.data ?? {}} />

          <div onFocus={openPreview} onPointerDownCapture={openPreview}>
            <TabsCard
              config={config}
              boards={boardsQuery.data ?? []}
              helpCenterFlagEnabled={helpCenterFlagEnabled}
              supportInboxFlagEnabled={supportInboxFlagEnabled}
              feedbackFlagEnabled={feedbackFlagEnabled}
              changelogFlagEnabled={changelogFlagEnabled}
              supportTicketsFlagEnabled={supportTicketsFlagEnabled}
            />
          </div>

          <LauncherCard
            config={config}
            position={position}
            onPositionChange={setPosition}
            launcherLabel={launcherLabel}
            onLabelChange={setLauncherLabel}
            launcherGreeting={launcherGreeting}
            onGreetingChange={setLauncherGreeting}
            showReplies={supportInboxFlagEnabled}
            replyAlerts={replyAlerts}
            onReplyAlertsChange={setReplyAlerts}
            showUpdates={changelogFlagEnabled}
            changelogTabOn={changelogTabOn}
            updates={updates}
            onUpdatesChange={setUpdates}
            onFocusMoment={focusMoment}
            onClosePreview={closePreview}
          />

          <VisitorTrackingCard config={config} />

          <div
            ref={homeControls}
            className="[--widget-hero-primary:var(--primary)] [--widget-hero-background:var(--background)]"
            onFocus={openPreview}
            onPointerDownCapture={openPreview}
          >
            <HomeCustomizationCard
              home={homeDraft}
              heroImageUrl={config.home?.heroImageUrl ?? null}
              onHomeChange={setHomeDraft}
            />
          </div>

          <div onFocus={openPreview} onPointerDownCapture={openPreview}>
            <AssistantLinkCard assistant={config.messenger?.assistant} />
          </div>
        </div>

        <WidgetPreviewColumn
          onPalette={showPalette}
          position={position}
          label={launcherLabel.trim() || undefined}
          greeting={launcherGreeting.trim()}
          refreshKey={previewRefreshKey}
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          moment={moment}
          replay={focus.replay}
          replyAlerts={replyAlerts}
          updates={updates}
          // Resolved in place, like supportTeamName: importing that module here
          // splits it into its own chunk and costs the admin inbox a request.
          teamName={config.messenger?.teamName?.trim() || settings?.name?.trim() || ''}
        />
      </div>
    </SettingsPage>
  )
}

/**
 * The live preview column. It owns the preview's theme and its wait for
 * hydration, so the preview appearing re-renders this column alone rather
 * than every settings card beside it.
 */
export function WidgetPreviewColumn({
  onPalette,
  position,
  label,
  greeting,
  refreshKey,
  open,
  onOpenChange,
  moment,
  replay,
  replyAlerts,
  updates,
  teamName,
}: {
  onPalette?: (palette: PreviewPalette) => void
  position: 'bottom-right' | 'bottom-left'
  label?: string
  greeting: string
  refreshKey: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What the closed preview shows above its launcher. */
  moment: PreviewMoment
  /** Changes whenever a moment is picked, so it shows again. */
  replay: number
  replyAlerts: ReplyAlerts
  updates: LauncherUpdates
  /** The Messenger team name, else the workspace name: what real reply cards say. */
  teamName: string
}) {
  // The preview theme follows the admin's own theme until the button overrides
  // it. resolvedTheme must not affect render output until hydration is done:
  // SSR renders it as undefined but the client hydrates with the real value,
  // and React doesn't patch attribute mismatches during hydration, so the
  // button would keep its stale server-rendered pressed state forever. Gating
  // on hydration keeps it consistent (and holds the iframe back one tick
  // instead of flashing a light widget at dark users and reloading).
  const { resolvedTheme } = useTheme()
  const hydrated = useHydrated()
  const [previewThemeOverride, setPreviewThemeOverride] = useState<PreviewTheme | null>(null)
  // A theme with one mode shows that mode to every visitor, so the preview
  // shows it too and offers no other.
  const themeMode = useWorkspaceSettings()?.brandingConfig?.themeMode
  const bothThemes = previewThemes(themeMode).length > 1
  const previewTheme = resolvePreviewTheme(
    previewThemeOverride ?? (hydrated && resolvedTheme === 'dark' ? 'dark' : 'light'),
    themeMode
  )
  const intl = useIntl()
  const scene = useMemo(
    () =>
      buildPreviewScene(intl, {
        moment,
        greeting,
        replyAlerts,
        updates,
        teamName,
        now: new Date(),
      }),
    [intl, moment, greeting, replyAlerts, updates, teamName]
  )
  const darkPreviewLabel = intl.formatMessage({
    id: 'settings.widget.preview.dark',
    defaultMessage: 'Dark preview',
  })

  return (
    <div className="xl:sticky xl:top-6 min-w-0 xl:h-[calc(100vh-7.5rem)] flex flex-col">
      <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
        <span className="text-sm font-medium">
          <FormattedMessage
            id="admin.settings.widget.settingsPage.livePreview"
            defaultMessage="Live preview"
          />
        </span>
        {bothThemes && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={darkPreviewLabel}
                aria-pressed={previewTheme === 'dark'}
                onClick={() => setPreviewThemeOverride(previewTheme === 'dark' ? 'light' : 'dark')}
                // On, the button fills and its moon is solid, so the state
                // reads at a glance.
                className={cn(
                  'flex size-8 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                  previewTheme === 'dark'
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border text-muted-foreground hover:text-foreground'
                )}
              >
                {previewTheme === 'dark' ? (
                  <MoonSolidIcon className="size-4" aria-hidden="true" data-icon="moon-solid" />
                ) : (
                  <MoonIcon className="size-4" aria-hidden="true" data-icon="moon-outline" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>{darkPreviewLabel}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="flex-1 min-h-0">
        {hydrated && (
          <WidgetPreview
            onPalette={onPalette}
            position={position}
            label={label}
            scene={scene}
            sceneKey={replay}
            open={open}
            onOpenChange={onOpenChange}
            theme={previewTheme}
            refreshKey={refreshKey}
          />
        )}
      </div>
    </div>
  )
}

function VisibilityCard({
  initialEnabled,
  status,
}: {
  initialEnabled: boolean
  status: WidgetConnectionStatus
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)
  const [enabled, setEnabled] = useState(initialEnabled)
  const presence = widgetInstallPresence({
    connected: Boolean(status.hasWidgetInstalled),
    enabled,
    originHost: status.widgetOriginHost,
  })
  const idle = presence.tone === 'idle'

  async function handleToggle(checked: boolean) {
    const previous = enabled
    setEnabled(checked)
    setSaving(true)
    try {
      await updateWidgetConfig.mutateAsync({ enabled: checked })
      startTransition(() => router.invalidate())
    } catch {
      setEnabled(previous)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.widget.settingsPage.visibility',
        defaultMessage: 'Visibility',
      })}
      action={
        <Button asChild size="sm" variant={idle ? 'default' : 'outline'} className="shrink-0">
          <Link to="/admin/settings/widget/install">
            {idle
              ? intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.setUp',
                  defaultMessage: 'Set it up',
                })
              : intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.viewInstallation',
                  defaultMessage: 'View installation',
                })}
            <ArrowRightIcon className="rtl:-scale-x-100 h-3.5 w-3.5" />
          </Link>
        </Button>
      }
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.showOnYourWebsite',
            defaultMessage: 'Show on your website',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.visitorsSeeTheLauncher',
            defaultMessage: 'Visitors see the launcher on pages where you added it.',
          })}
          htmlFor="widget-toggle"
          control={
            <Switch
              id="widget-toggle"
              checked={enabled}
              onCheckedChange={handleToggle}
              disabled={saving || isPending}
            />
          }
        />
        <WidgetConnectionRow
          label={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.installStatus',
            defaultMessage: 'Install status',
          })}
          status={status}
          enabled={enabled}
        />
      </SettingRows>
    </SettingsCard>
  )
}

export function TabsCard({
  config,
  boards,
  helpCenterFlagEnabled,
  supportInboxFlagEnabled,
  feedbackFlagEnabled,
  changelogFlagEnabled,
  supportTicketsFlagEnabled,
}: {
  config: {
    defaultBoard?: string
    helpSearchPlaceholder?: string
    tabs?: {
      feedback?: boolean
      changelog?: boolean
      help?: boolean
      messenger?: boolean
      tickets?: boolean
      home?: boolean
    }
  }
  boards: { id: string; name: string; slug: string }[]
  helpCenterFlagEnabled: boolean
  supportInboxFlagEnabled: boolean
  feedbackFlagEnabled: boolean
  changelogFlagEnabled: boolean
  supportTicketsFlagEnabled: boolean
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)
  const [defaultBoard, setDefaultBoard] = useState(config.defaultBoard ?? '')
  const [tabs, setTabs] = useState({
    home: config.tabs?.home ?? true,
    messenger: config.tabs?.messenger ?? true,
    tickets: config.tabs?.tickets ?? true,
    feedback: config.tabs?.feedback ?? true,
    changelog: config.tabs?.changelog ?? true,
    help: config.tabs?.help ?? false,
  })

  const showHelpToggle = helpCenterFlagEnabled
  const showMessagesToggle = supportInboxFlagEnabled
  const showTicketsToggle = supportTicketsFlagEnabled
  const bothContentProductsOn = feedbackFlagEnabled && changelogFlagEnabled
  const contentSectionCount = [
    feedbackFlagEnabled && tabs.feedback,
    changelogFlagEnabled && tabs.changelog,
    helpCenterFlagEnabled && tabs.help,
    supportInboxFlagEnabled && tabs.messenger,
    supportTicketsFlagEnabled && tabs.tickets,
  ].filter(Boolean).length
  const lastSectionLock = contentSectionCount <= 1
  const lockFeedbackOff =
    tabs.feedback && (bothContentProductsOn ? !tabs.changelog : lastSectionLock)
  const lockChangelogOff =
    tabs.changelog && (bothContentProductsOn ? !tabs.feedback : lastSectionLock)
  const pairLockHint = (other: 'feedback' | 'changelog') =>
    intl.formatMessage(
      {
        id: 'admin.settings.widget.settingsPage.pairLockHint',
        defaultMessage:
          'At least one of Feedback or Changelog stays on. {other, select, feedback {Turn on Feedback to turn this off.} other {Turn on Changelog to turn this off.}}',
      },
      { other }
    )
  const lastSectionHint = intl.formatMessage({
    id: 'admin.settings.widget.settingsPage.lastSectionHint',
    defaultMessage: 'The widget needs at least one section.',
  })

  const isBusy = saving || isPending

  async function save(updates: Parameters<typeof updateWidgetConfig.mutateAsync>[0]) {
    setSaving(true)
    try {
      await updateWidgetConfig.mutateAsync(updates)
      startTransition(() => router.invalidate())
    } finally {
      setSaving(false)
    }
  }

  /** Persist one tab flag, reverting local state on error. */
  async function saveTab(key: keyof typeof tabs, checked: boolean) {
    const prev = tabs[key]
    setTabs({ ...tabs, [key]: checked })
    setSaving(true)
    try {
      await updateWidgetConfig.mutateAsync({ tabs: { [key]: checked } })
      startTransition(() => router.invalidate())
    } catch {
      setTabs({ ...tabs, [key]: prev })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.widget.settingsPage.tabs',
        defaultMessage: 'Tabs',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.widget.settingsPage.chooseWhichTabsThe',
        defaultMessage:
          'Choose which tabs the widget shows. The tab bar hides with a single section.',
      })}
    >
      <SettingRows>
        <TabRow
          id="tab-home"
          label={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.home',
            defaultMessage: 'Home',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.greetsUsersAndLinks',
            defaultMessage:
              'Greets users and links to your sections. Appears when two or more sections are on.',
          })}
          checked={tabs.home}
          disabled={isBusy}
          onChange={(checked) => void saveTab('home', checked)}
        />

        {showMessagesToggle && (
          <TabRow
            id="tab-messages"
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.messages',
              defaultMessage: 'Messages',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.liveChatConversations',
              defaultMessage: 'Live chat conversations',
            })}
            checked={tabs.messenger}
            disabled={isBusy || (tabs.messenger && lastSectionLock)}
            disabledHint={lastSectionHint}
            onChange={(checked) => {
              if (!checked && lastSectionLock) return
              void saveTab('messenger', checked)
            }}
          />
        )}

        {showTicketsToggle && (
          <TabRow
            id="tab-tickets"
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.tickets',
              defaultMessage: 'Tickets',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.shownOnlyWhenA',
              defaultMessage: 'Shown only when a customer has tickets',
            })}
            checked={tabs.tickets}
            disabled={isBusy || (tabs.tickets && lastSectionLock)}
            disabledHint={lastSectionHint}
            onChange={(checked) => {
              if (!checked && lastSectionLock) return
              void saveTab('tickets', checked)
            }}
          />
        )}

        {feedbackFlagEnabled && (
          <TabRow
            id="tab-feedback"
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.feedback',
              defaultMessage: 'Feedback',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.searchVoteAndCreate',
              defaultMessage: 'Search, vote and create posts',
            })}
            checked={tabs.feedback}
            disabled={isBusy || lockFeedbackOff}
            disabledHint={bothContentProductsOn ? pairLockHint('changelog') : lastSectionHint}
            onChange={(checked) => {
              if (!checked && lockFeedbackOff) return
              void saveTab('feedback', checked)
            }}
          />
        )}

        {showHelpToggle && (
          <TabRow
            id="tab-help"
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.help',
              defaultMessage: 'Help',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.browseAndSearchHelp',
              defaultMessage: 'Browse and search help center articles',
            })}
            checked={tabs.help}
            disabled={isBusy || (tabs.help && lastSectionLock)}
            disabledHint={lastSectionHint}
            onChange={(checked) => {
              if (!checked && lastSectionLock) return
              void saveTab('help', checked)
            }}
          />
        )}

        {changelogFlagEnabled && (
          <TabRow
            id="tab-changelog"
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.changelog',
              defaultMessage: 'Changelog',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.showProductUpdatesAnd',
              defaultMessage: 'Show product updates and shipped features',
            })}
            checked={tabs.changelog}
            disabled={isBusy || lockChangelogOff}
            disabledHint={bothContentProductsOn ? pairLockHint('feedback') : lastSectionHint}
            onChange={(checked) => {
              if (!checked && lockChangelogOff) return
              void saveTab('changelog', checked)
            }}
          />
        )}
      </SettingRows>

      {showHelpToggle && tabs.help && (
        <div className="mt-4 space-y-2 border-t border-border/50 pt-4">
          <Label htmlFor="help-search-placeholder" className="text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.helpSearchPlaceholder"
              defaultMessage="Help search placeholder"
            />
          </Label>
          <Input
            id="help-search-placeholder"
            defaultValue={config.helpSearchPlaceholder ?? ''}
            maxLength={80}
            placeholder={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.helpSearchPlaceholderExample',
              defaultMessage: 'e.g. Search help…',
            })}
            disabled={isBusy}
            onBlur={(e) => {
              const value = e.target.value.trim()
              if (value === (config.helpSearchPlaceholder ?? '')) return
              void save({ helpSearchPlaceholder: value })
            }}
          />
          <p className="text-[13px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.helpSearchPlaceholderHint"
              defaultMessage="Shown to every visitor as typed. Leave blank for the default in the visitor's language."
            />
          </p>
        </div>
      )}

      {feedbackFlagEnabled && (
        <div className="mt-4 space-y-2 border-t border-border/50 pt-4">
          <Label className="text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.defaultBoard"
              defaultMessage="Default board"
            />
          </Label>
          <Select
            value={defaultBoard || ''}
            onValueChange={(val) => {
              setDefaultBoard(val)
              void save({ defaultBoard: val })
            }}
            disabled={isBusy}
          >
            <SelectTrigger
              className="w-full"
              onClear={
                defaultBoard
                  ? () => {
                      setDefaultBoard('')
                      void save({ defaultBoard: '' })
                    }
                  : undefined
              }
            >
              <SelectValue
                placeholder={intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.noDefaultBoard',
                  defaultMessage: 'No default board',
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {boards.map((board) => (
                <SelectItem key={board.id} value={board.slug}>
                  {board.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[13px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.whichBoardNewPosts"
              defaultMessage="Which board new posts from the widget default to."
            />
          </p>
        </div>
      )}
    </SettingsCard>
  )
}

/**
 * Whether the widget counts pageviews from the host page and remembers
 * returning visitors. An absent switch shows as on, which is what the embed
 * receives wherever the plan includes visitor analytics.
 */
export function VisitorTrackingCard({
  config,
}: {
  config: { visitorAnalytics?: boolean; visitorDeviceTracking?: boolean }
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)
  const [analytics, setAnalytics] = useState(config.visitorAnalytics ?? true)
  const [deviceId, setDeviceId] = useState(config.visitorDeviceTracking ?? true)
  const isBusy = saving || isPending

  async function save(key: 'visitorAnalytics' | 'visitorDeviceTracking', checked: boolean) {
    const setLocal = key === 'visitorAnalytics' ? setAnalytics : setDeviceId
    const previous = key === 'visitorAnalytics' ? analytics : deviceId
    setLocal(checked)
    setSaving(true)
    try {
      await updateWidgetConfig.mutateAsync({ [key]: checked })
      startTransition(() => router.invalidate())
    } catch {
      setLocal(previous)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'settings.widget.visitorTracking.title',
        defaultMessage: 'Visitor tracking',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'settings.widget.visitorTracking.pageViews.label',
            defaultMessage: 'Count page views on your site',
          })}
          description={intl.formatMessage({
            id: 'settings.widget.visitorTracking.pageViews.description',
            defaultMessage: 'Shows page views from your site in Analytics.',
          })}
          htmlFor="widget-visitor-analytics"
          control={
            <Switch
              id="widget-visitor-analytics"
              checked={analytics}
              onCheckedChange={(checked) => void save('visitorAnalytics', checked)}
              disabled={isBusy}
            />
          }
        />
        <SettingRow
          label={intl.formatMessage({
            id: 'settings.widget.visitorTracking.deviceId.label',
            defaultMessage: 'Remember returning visitors',
          })}
          description={
            <FormattedMessage
              id="settings.widget.visitorTracking.deviceId.description"
              defaultMessage="Stores a device id in the visitor's browser. A consent banner can hold tracking with the SDK's <code>tracking: false</code> option."
              values={{ code: (chunks) => <code>{chunks}</code> }}
            />
          }
          htmlFor="widget-visitor-device"
          disabled={!analytics}
          control={
            <Switch
              id="widget-visitor-device"
              checked={deviceId}
              onCheckedChange={(checked) => void save('visitorDeviceTracking', checked)}
              disabled={!analytics || isBusy}
            />
          }
        />
      </SettingRows>
    </SettingsCard>
  )
}

function TabRow({
  id,
  label,
  description,
  checked,
  disabled,
  disabledHint,
  onChange,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  disabled: boolean
  /** Why the switch is locked, shown as a tooltip so an inert control never
   *  reads as broken. */
  disabledHint?: string
  onChange: (checked: boolean) => void
}) {
  const intl = useIntl()
  const showHint = disabled && !!disabledHint
  const switchControl = (
    <Switch
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={intl.formatMessage(
        { id: 'admin.settings.widget.settingsPage.tabSwitch', defaultMessage: '{label} tab' },
        { label }
      )}
      // Disabled controls swallow pointer events, which would keep the
      // wrapper tooltip from ever opening; route them to the span instead.
      className={showHint ? 'pointer-events-none' : undefined}
    />
  )
  return (
    <SettingRow
      label={label}
      description={description}
      htmlFor={id}
      control={
        showHint ? (
          <TooltipProvider delay={200}>
            <Tooltip>
              {/* span trigger so the tooltip works over a disabled control */}
              <TooltipTrigger asChild>
                <span tabIndex={0} className="inline-flex rounded-full">
                  {switchControl}
                </span>
              </TooltipTrigger>
              <TooltipContent side="left">{disabledHint}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          switchControl
        )
      }
    />
  )
}

/**
 * One hero color slot: a swatch that opens the shared picker. Empty means
 * "brand color", shown as a primary-tinted swatch with a dashed ring so it
 * reads as inherited rather than chosen.
 */
function HeroColorSwatch({
  label,
  value,
  inherited,
  disabled,
  onChange,
}: {
  label: string
  value?: string
  inherited: string
  disabled?: boolean
  onChange: (color: string) => void
}) {
  const isCustom = !!value
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/50"
        >
          <span
            className={cn(
              'size-4 rounded-full border',
              isCustom ? 'border-border/50' : 'border-dashed border-muted-foreground/50'
            )}
            style={{ backgroundColor: value || inherited }}
            aria-hidden
          />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto space-y-2 p-3" align="start">
        <ColorPickerGrid selectedColor={value ?? ''} onColorChange={onChange} />
        <ColorHexInput color={value ?? ''} onColorChange={onChange} />
      </PopoverContent>
    </Popover>
  )
}

function HomeCustomizationCard({
  home,
  heroImageUrl,
  onHomeChange,
}: {
  home: WidgetHomeConfig
  /** Server-resolved hero image URL (the key itself never reaches the client). */
  heroImageUrl: string | null
  onHomeChange: (home: WidgetHomeConfig) => void
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const uploadHero = useUploadWidgetHeroImage()
  const deleteHero = useDeleteWidgetHeroImage()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)

  const isBusy = saving || isPending || uploadHero.isPending || deleteHero.isPending
  const cards = home.cards?.length ? home.cards : DEFAULT_WIDGET_HOME_CARDS
  const primary = 'var(--widget-hero-primary)'
  // The widget falls back to From when To is absent. An explicit empty
  // string resets that endpoint to the brand colour.
  const gradient = {
    from: home.gradient?.from || primary,
    to: (home.gradient?.to ?? home.gradient?.from) || primary,
  }

  async function handleHeroFile(file: File | undefined) {
    if (!file) return
    await uploadHero.mutateAsync(file)
    // The upload fn also switches the header style server-side; mirror locally
    // so the select + preview reflect it immediately.
    onHomeChange({ ...home, headerStyle: 'image' })
    startTransition(() => router.invalidate())
  }

  async function handleHeroRemove() {
    await deleteHero.mutateAsync()
    onHomeChange({ ...home, headerStyle: 'plain' })
    startTransition(() => router.invalidate())
  }

  async function save(updates: WidgetHomeConfig, revert: () => void) {
    setSaving(true)
    try {
      await updateWidgetConfig.mutateAsync({ home: updates })
      startTransition(() => router.invalidate())
    } catch {
      revert()
    } finally {
      setSaving(false)
    }
  }

  /** Apply + persist a partial home update, reverting local state on failure. */
  function commit(patch: WidgetHomeConfig) {
    const prev = home
    const next = { ...home, ...patch }
    onHomeChange(next)
    void save(patch, () => onHomeChange(prev))
  }

  /** Persist a full replacement of the cards array (order matters). */
  function commitCards(next: WidgetHomeCard[]) {
    commit({ cards: next })
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.widget.settingsPage.home',
        defaultMessage: 'Home',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.widget.settingsPage.theGreetingHeaderAnd',
        defaultMessage: 'The greeting, header and cards shown on the Home tab.',
      })}
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="home-greeting" className="text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.greeting"
              defaultMessage="Greeting"
            />
          </Label>
          <Input
            id="home-greeting"
            defaultValue={home.greeting ?? ''}
            maxLength={120}
            placeholder={intl.formatMessage(
              {
                id: 'admin.settings.widget.settingsPage.greetingPlaceholder',
                defaultMessage: 'Hi {token} 👋',
              },
              { token: '{name}' }
            )}
            onBlur={(e) => {
              const value = e.target.value.trim()
              if (value === (home.greeting ?? '')) return
              commit({ greeting: value })
            }}
            disabled={isBusy}
          />
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.greetingHint"
              defaultMessage="Use <code>{token}</code> to greet signed-in users by first name."
              values={{
                token: '{name}',
                code: (chunks: ReactNode) => (
                  <code className="text-[11px]" dir="ltr">
                    {chunks}
                  </code>
                ),
              }}
            />
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="home-subtitle" className="text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.subtitle"
              defaultMessage="Subtitle"
            />
          </Label>
          <Input
            id="home-subtitle"
            defaultValue={home.subtitle ?? ''}
            maxLength={200}
            placeholder={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.howCanWeHelp',
              defaultMessage: 'How can we help?',
            })}
            onBlur={(e) => {
              const value = e.target.value.trim()
              if (value === (home.subtitle ?? '')) return
              commit({ subtitle: value })
            }}
            disabled={isBusy}
          />
        </div>

        <div className="space-y-2">
          <Label className="text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.background"
              defaultMessage="Background"
            />
          </Label>
          {/* Visual radio tiles: every style is visible at a glance (no
              dropdown to open), and the options panel below reads as attached
              to the selected tile: one bordered group, morphing per choice. */}
          <div
            role="radiogroup"
            aria-label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.homeBackgroundStyle',
              defaultMessage: 'Home background style',
            })}
          >
            <div className="grid grid-cols-4 gap-2">
              {(
                [{ id: 'plain' }, { id: 'gradient' }, { id: 'pattern' }, { id: 'image' }] as const
              ).map((tile) => {
                const active = (home.headerStyle ?? 'plain') === tile.id
                return (
                  <button
                    key={tile.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={isBusy}
                    onClick={() => commit({ headerStyle: tile.id })}
                    className={cn(
                      'flex flex-col items-center gap-1 rounded-lg border p-1.5 text-xs transition-colors',
                      active
                        ? 'border-primary ring-1 ring-primary'
                        : 'border-border hover:border-primary/50'
                    )}
                  >
                    {tile.id === 'image' ? (
                      heroImageUrl ? (
                        <img
                          src={heroImageUrl}
                          alt=""
                          className="h-10 w-full rounded-md border border-border/40 object-cover"
                        />
                      ) : (
                        <span className="flex h-10 w-full items-center justify-center rounded-md border border-dashed border-border bg-muted/40">
                          <PhotoIcon className="size-4 text-muted-foreground/60" />
                        </span>
                      )
                    ) : (
                      <span
                        className="h-10 w-full rounded-md border border-border/40 bg-(--widget-hero-background)"
                        style={
                          heroBackdropStyle({
                            headerStyle: tile.id,
                            pattern: home.pattern,
                            gradient,
                          }) ?? undefined
                        }
                        aria-hidden
                      />
                    )}
                    <span className="text-muted-foreground">
                      <FormattedMessage
                        id="admin.settings.widget.settingsPage.backgroundStyle"
                        defaultMessage="{style, select, gradient {Gradient} pattern {Pattern} image {Image} other {Plain}}"
                        values={{ style: tile.id }}
                      />
                    </span>
                  </button>
                )
              })}
            </div>

            {home.headerStyle === 'pattern' && (
              <div className="mt-3 space-y-1.5">
                <Label className="text-[13px] font-medium">
                  <FormattedMessage
                    id="admin.settings.widget.settingsPage.pattern"
                    defaultMessage="Pattern"
                  />
                </Label>
                <div className="grid grid-cols-4 gap-2">
                  {WIDGET_HERO_PATTERNS.map((preset) => {
                    const active = (home.pattern ?? 'mesh') === preset.id
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={isBusy}
                        onClick={() => commit({ pattern: preset.id })}
                        className={cn(
                          'flex flex-col items-center gap-1 rounded-lg border p-1.5 text-xs transition-colors',
                          active
                            ? 'border-primary ring-1 ring-primary'
                            : 'border-border hover:border-primary/50'
                        )}
                      >
                        <span
                          className="h-8 w-full rounded-md bg-(--widget-hero-background)"
                          style={
                            heroBackdropStyle({
                              headerStyle: 'pattern',
                              pattern: preset.id,
                              gradient,
                            }) ?? undefined
                          }
                          aria-hidden
                        />
                        <span className="text-muted-foreground">
                          <FormattedMessage
                            id="admin.settings.widget.settingsPage.patternName"
                            defaultMessage="{pattern, select, dots {Dots} grid {Grid} waves {Waves} other {Mesh}}"
                            values={{ pattern: preset.id }}
                          />
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {(home.headerStyle === 'gradient' || home.headerStyle === 'pattern') && (
              <div className="mt-3 space-y-1.5">
                <Label className="text-[13px] font-medium">
                  <FormattedMessage
                    id="admin.settings.widget.settingsPage.colors"
                    defaultMessage="Colors"
                  />
                </Label>
                <div className="flex items-center gap-2">
                  <HeroColorSwatch
                    label={intl.formatMessage({
                      id: 'admin.settings.widget.settingsPage.from',
                      defaultMessage: 'From',
                    })}
                    value={home.gradient?.from}
                    inherited={gradient.from}
                    disabled={isBusy}
                    onChange={(color) => commit({ gradient: { ...home.gradient, from: color } })}
                  />
                  <HeroColorSwatch
                    label={intl.formatMessage({
                      id: 'admin.settings.widget.settingsPage.to',
                      defaultMessage: 'To',
                    })}
                    value={home.gradient?.to}
                    inherited={gradient.to}
                    disabled={isBusy}
                    onChange={(color) => commit({ gradient: { ...home.gradient, to: color } })}
                  />
                  {(home.gradient?.from || home.gradient?.to) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      disabled={isBusy}
                      onClick={() => commit({ gradient: { from: '', to: '' } })}
                    >
                      <FormattedMessage
                        id="admin.settings.widget.settingsPage.useBrandColor"
                        defaultMessage="Use brand color"
                      />
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.widget.settingsPage.aBackdropForThe"
              defaultMessage="A backdrop for the Home tab that fades into the background."
            />
          </p>
        </div>

        {home.headerStyle === 'image' && (
          <div className="space-y-2 rounded-lg border border-border/50 p-3">
            {heroImageUrl ? (
              <div className="flex items-center gap-3">
                <img
                  src={heroImageUrl}
                  alt=""
                  className="h-16 w-10 rounded-md border border-border/50 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-foreground">
                    <FormattedMessage
                      id="admin.settings.widget.settingsPage.backgroundImage"
                      defaultMessage="Background image"
                    />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.widget.settingsPage.shownBehindTheWhole"
                      defaultMessage="Shown behind the whole widget, fading into the content"
                    />
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive"
                  disabled={isBusy}
                  onClick={() => void handleHeroRemove()}
                  aria-label={intl.formatMessage({
                    id: 'admin.settings.widget.settingsPage.removeBackgroundImage',
                    defaultMessage: 'Remove background image',
                  })}
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.widget.settingsPage.uploadAnImageTo"
                  defaultMessage="Upload an image to fill the open widget (recommended ~800×1400px, portrait). It covers the full panel."
                />
              </p>
            )}
            <label className="inline-flex">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                disabled={isBusy}
                onChange={(e) => {
                  void handleHeroFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <span
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center rounded-md border border-border px-2.5 text-xs font-medium transition-colors hover:bg-muted',
                  isBusy && 'pointer-events-none opacity-50'
                )}
              >
                {uploadHero.isPending
                  ? intl.formatMessage({
                      id: 'admin.settings.widget.settingsPage.uploading',
                      defaultMessage: 'Uploading…',
                    })
                  : heroImageUrl
                    ? intl.formatMessage({
                        id: 'admin.settings.widget.settingsPage.replaceImage',
                        defaultMessage: 'Replace image',
                      })
                    : intl.formatMessage({
                        id: 'admin.settings.widget.settingsPage.uploadImage',
                        defaultMessage: 'Upload image',
                      })}
              </span>
            </label>
          </div>
        )}

        <SettingRows className="border-t border-border/50 pt-4">
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.workspaceIcon',
              defaultMessage: 'Workspace icon',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.showYourIconIn',
              defaultMessage: 'Show your icon in the Home header (set under General).',
            })}
            htmlFor="home-show-logo"
            control={
              <Switch
                id="home-show-logo"
                checked={home.showLogo ?? true}
                onCheckedChange={(checked) => commit({ showLogo: checked })}
                disabled={isBusy}
              />
            }
          />
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.teamAvatars',
              defaultMessage: 'Team avatars',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.showTeammateFacesIn',
              defaultMessage: 'Show teammate faces in the Home header.',
            })}
            htmlFor="home-team-avatars"
            control={
              <Switch
                id="home-team-avatars"
                checked={home.showTeamAvatars ?? true}
                onCheckedChange={(checked) => commit({ showTeamAvatars: checked })}
                disabled={isBusy}
              />
            }
          />
        </SettingRows>

        <HomeCardsList cards={cards} onChange={commitCards} disabled={isBusy} />
      </div>
    </SettingsCard>
  )
}

export function AssistantLinkCard({
  assistant,
}: {
  assistant?: { enabled?: boolean; respond?: boolean; name?: string } | undefined
}) {
  const intl = useIntl()
  const off = assistant?.enabled === false
  // Paused: switched on but not replying (the Agent switch on Quackback AI Setup).
  const paused = !off && assistant?.respond === false
  return (
    <SettingsCard flush>
      <SettingsList>
        <SettingsListRow
          to="/admin/settings/ai/setup"
          leading={<RowIcon icon={SparklesIcon} />}
          title={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.aiAgent',
            defaultMessage: 'AI agent',
          })}
          badges={
            off ? <StateBadge state="off" /> : paused ? <StateBadge state="paused" /> : undefined
          }
          meta={
            off
              ? intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.agentOff',
                  defaultMessage: 'Turn it on in AI & Automation',
                })
              : paused
                ? intl.formatMessage({
                    id: 'admin.settings.widget.settingsPage.agentPaused',
                    defaultMessage: 'Resume it in AI & Automation',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.widget.settingsPage.agentConfigure',
                    defaultMessage: 'Configure in AI & Automation',
                  })
          }
        />
      </SettingsList>
    </SettingsCard>
  )
}
