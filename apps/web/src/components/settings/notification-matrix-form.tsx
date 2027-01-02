import { useCallback, useEffect, useMemo, useState } from 'react'
import { useIntl, type IntlShape } from 'react-intl'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Switch } from '@/components/ui/switch'
import { useMutation } from '@tanstack/react-query'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { AUTOSAVE } from '@/lib/client/autosave'
import {
  catalogByGroup,
  catalogForSurface,
  deliversOn,
  type NotificationChannel,
  type NotificationGroup,
  type NotificationTypeMeta,
} from '@/lib/shared/notifications/catalog'
import {
  getNotificationPreferencesFn,
  updateNotificationPreferencesFn,
  type NotificationPreferences,
} from '@/lib/server/functions/user'
import type { NotificationMatrix } from '@/lib/server/domains/subscriptions/notification-matrix'
import { ONBOARDING_TIPS_KEY } from '@/lib/shared/onboarding-tips'
import { errorText } from '@/lib/client/error-text'
import { ADMIN_TYPE_LABELS } from './notification-matrix-admin-labels'

type Message = { id: string; defaultMessage: string }

/** Groups the portal shows are worded in the app's language; an admin-only
 *  group keeps its English label, like its rows. */
const GROUP_LABELS: Record<NotificationGroup, Message | string> = {
  feedback: { id: 'portal.settings.notifications.group.feedback', defaultMessage: 'Feedback' },
  support: { id: 'portal.settings.notifications.group.support', defaultMessage: 'Support' },
  changelog: { id: 'portal.settings.notifications.group.changelog', defaultMessage: 'Changelog' },
}

function groupLabel(group: NotificationGroup, intl: IntlShape): string {
  const label = GROUP_LABELS[group]
  return typeof label === 'string' ? label : intl.formatMessage(label)
}

// Push is not offered until it is delivered.
const CHANNEL_LABELS = {
  inApp: { id: 'portal.settings.notifications.channel.inApp', defaultMessage: 'In-app' },
  email: { id: 'portal.settings.notifications.channel.email', defaultMessage: 'Email' },
} as const satisfies Partial<Record<NotificationChannel, Message>>

/** The rows the portal shows, in the app's language. The rows only the admin
 *  shows are in ADMIN_TYPE_LABELS. */
export const TYPE_LABELS: Partial<
  Record<NotificationTypeMeta['type'], { label: Message; description: Message }>
> = {
  post_status_changed: {
    label: {
      id: 'portal.settings.notifications.type.statusChanged.label',
      defaultMessage: 'Status changed',
    },
    description: {
      id: 'portal.settings.notifications.type.statusChanged.description',
      defaultMessage: 'A post you follow changes status',
    },
  },
  comment_created: {
    label: {
      id: 'portal.settings.notifications.type.newComment.label',
      defaultMessage: 'New comment',
    },
    description: {
      id: 'portal.settings.notifications.type.newComment.description',
      defaultMessage: 'Someone comments on a post you follow',
    },
  },
  post_mentioned: {
    label: {
      id: 'portal.settings.notifications.type.postMention.label',
      defaultMessage: 'Mentioned in a post',
    },
    description: {
      id: 'portal.settings.notifications.type.postMention.description',
      defaultMessage: 'Someone @-mentions you in a post',
    },
  },
  post_moderated: {
    label: {
      id: 'portal.settings.notifications.type.postModerated.label',
      defaultMessage: 'Post reviewed',
    },
    description: {
      id: 'portal.settings.notifications.type.postModerated.description',
      defaultMessage: 'The team publishes or declines a post or comment you wrote',
    },
  },
  comment_mentioned: {
    label: {
      id: 'portal.settings.notifications.type.commentMention.label',
      defaultMessage: 'Mentioned in a comment',
    },
    description: {
      id: 'portal.settings.notifications.type.commentMention.description',
      defaultMessage: 'Someone @-mentions you in a comment',
    },
  },
  ticket_status_changed: {
    label: {
      id: 'portal.settings.notifications.type.ticketStatusChanged.label',
      defaultMessage: 'Ticket status changed',
    },
    description: {
      id: 'portal.settings.notifications.type.ticketStatusChanged.description',
      defaultMessage: 'A ticket you own changes status',
    },
  },
  ticket_replied: {
    label: {
      id: 'portal.settings.notifications.type.ticketReplied.label',
      defaultMessage: 'Ticket replies',
    },
    description: {
      id: 'portal.settings.notifications.type.ticketReplied.description',
      defaultMessage: 'A ticket you follow receives a reply',
    },
  },
  ticket_created: {
    label: {
      id: 'portal.settings.notifications.type.ticketCreated.label',
      defaultMessage: 'Ticket received',
    },
    description: {
      id: 'portal.settings.notifications.type.ticketCreated.description',
      defaultMessage: 'Confirmation when we receive your ticket',
    },
  },
  changelog_published: {
    label: {
      id: 'portal.settings.notifications.type.changelogPublished.label',
      defaultMessage: 'Changelog published',
    },
    description: {
      id: 'portal.settings.notifications.type.changelogPublished.description',
      defaultMessage: 'A new changelog entry is published',
    },
  },
  status_incident: {
    label: {
      id: 'portal.settings.notifications.type.statusIncident.label',
      defaultMessage: 'Status incident',
    },
    description: {
      id: 'portal.settings.notifications.type.statusIncident.description',
      defaultMessage: 'A status incident or maintenance window is posted',
    },
  },
}

/**
 * One notification-type x channel matrix, grouped into per-group tabs.
 *
 * `initialPreferences`: when the caller's own loader already fetched these
 * (the portal preferences page and the admin notifications page fold this
 * into their document response, since a separate post-hydration request would
 * redo the session/principal lookup that loader already paid for), pass the
 * result here to skip the mount fetch. Without it, or when the loader's read
 * failed (null), the form fetches on mount.
 */
export function NotificationMatrixForm({
  surface,
  initialPreferences,
}: {
  surface: 'admin' | 'portal'
  initialPreferences?: NotificationPreferences | null
}) {
  const intl = useIntl()
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(
    initialPreferences ?? null
  )
  const [loading, setLoading] = useState(!initialPreferences)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialPreferences) return
    let cancelled = false
    async function fetchPreferences() {
      try {
        const result = await getNotificationPreferencesFn({
          data: { workflows: surface === 'admin' },
        })
        if (!cancelled) setPreferences(result)
      } catch (err) {
        if (!cancelled) {
          setError(
            errorText(
              err,
              intl.formatMessage({
                id: 'portal.settings.notifications.loadFailed',
                defaultMessage: 'Failed to load preferences',
              })
            )
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    fetchPreferences()
    return () => {
      cancelled = true
    }
    // initialPreferences is a loader-time snapshot: intentionally excluded so a
    // later prop identity change (there isn't one across this form's lifetime)
    // never re-triggers the mount fetch it was meant to replace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const groups = useMemo(() => {
    const grouped = catalogByGroup(catalogForSurface(surface))
    return (Object.keys(grouped) as NotificationGroup[])
      .map((group) => ({ group, items: grouped[group] }))
      .filter((entry) => entry.items.length > 0)
  }, [surface])

  // Setup tips have no row of their own while they are on (quiet normal
  // state). After "Stop setup tips" the row appears so they can be turned back
  // on, and stays for the rest of the visit once it has appeared.
  const tipsOff = preferences?.matrix?.[ONBOARDING_TIPS_KEY]?.email === false
  const [showTips, setShowTips] = useState(tipsOff)
  useEffect(() => {
    if (tipsOff) setShowTips(true)
  }, [tipsOff])

  const [activeGroup, setActiveGroup] = useState<NotificationGroup | undefined>(
    () => groups[0]?.group
  )

  // Another page may have muted a workflow since this one opened. The server
  // keeps the workflow keys a save leaves out, so send only the changed one.
  const withoutWorkflows = (matrix?: NotificationMatrix): NotificationMatrix =>
    Object.fromEntries(
      Object.entries(matrix ?? {}).filter(([type]) => !type.startsWith('workflow.'))
    )

  // Every change saves on toggle; a failure reverts the switch and the global
  // autosave handler shows the one toast.
  const save = useMutation({
    meta: AUTOSAVE,
    mutationFn: (input: { matrix: NotificationMatrix } | { emailMuted: boolean }) =>
      updateNotificationPreferencesFn({ data: input }),
    onMutate: () => ({ previous: preferences }),
    onSuccess: (result) => setPreferences({ ...result, workflows: preferences?.workflows }),
    onError: (_error, _input, context) => {
      if (context?.previous) setPreferences(context.previous)
    },
  })

  // Toggle a single (type, channel) cell. The server persists whatever
  // matrix it's handed, so we read-modify-write the full object here.
  const setCell = useCallback(
    (type: string, channel: NotificationChannel, checked: boolean) => {
      if (!preferences) return
      const prevMatrix = preferences.matrix
      const nextMatrix: NotificationMatrix = {
        ...prevMatrix,
        [type]: { ...prevMatrix?.[type], [channel]: checked },
      }
      setPreferences({ ...preferences, matrix: nextMatrix })
      save.mutate({ matrix: withoutWorkflows(nextMatrix) })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preferences]
  )

  const setEmailMuted = useCallback(
    (checked: boolean) => {
      if (!preferences) return
      setPreferences({ ...preferences, emailMuted: checked })
      save.mutate({ emailMuted: checked })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preferences]
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <ArrowPathIcon className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error && !preferences) {
    return (
      <div className="rounded-lg bg-destructive/10 p-4">
        <p className="text-sm text-destructive">{error}</p>
      </div>
    )
  }

  if (!preferences) {
    return null
  }

  const busy = save.isPending
  // The admin page header shows the save status; the portal has none, so the
  // pause switch carries its own.
  const savingEmailMuted = busy && !!save.variables && 'emailMuted' in save.variables

  return (
    <div className="space-y-6">
      {/* Master email kill switch - overrides every "email" cell below. */}
      <Panel surface={surface} divided>
        <SettingRow
          label={intl.formatMessage({
            id: 'portal.settings.notifications.pauseAll.label',
            defaultMessage: 'Pause all email',
          })}
          description={
            surface === 'portal'
              ? intl.formatMessage({
                  id: 'portal.settings.notifications.pauseAll.customerDescription',
                  defaultMessage:
                    'Turn off email delivery for every notification type below. In-app notifications keep working. Replies from our team still reach you.',
                })
              : intl.formatMessage({
                  id: 'portal.settings.notifications.pauseAll.description',
                  defaultMessage: 'Stops email to you only. In-app notifications keep working.',
                })
          }
          control={
            <>
              {surface === 'portal' && savingEmailMuted && (
                <span
                  role="status"
                  aria-label={intl.formatMessage({
                    id: 'portal.settings.notifications.saving',
                    defaultMessage: 'Saving',
                  })}
                  className="inline-flex"
                >
                  <ArrowPathIcon className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                </span>
              )}
              <Switch
                aria-label={intl.formatMessage({
                  id: 'portal.settings.notifications.pauseAll.ariaLabel',
                  defaultMessage: 'Pause all email notifications',
                })}
                checked={preferences.emailMuted}
                onCheckedChange={setEmailMuted}
                disabled={busy}
              />
            </>
          }
          className="py-0"
        />
        {showTips ? (
          <SettingRow
            label={intl.formatMessage({
              id: 'portal.settings.notifications.setupTips.label',
              defaultMessage: 'Setup tips',
            })}
            description={intl.formatMessage({
              id: 'portal.settings.notifications.setupTips.description',
              defaultMessage: 'Emails with the next step while you set up this workspace.',
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: 'portal.settings.notifications.setupTips.ariaLabel',
                  defaultMessage: 'Setup tips by email',
                })}
                checked={!tipsOff}
                onCheckedChange={(checked) => setCell(ONBOARDING_TIPS_KEY, 'email', checked)}
                disabled={busy}
              />
            }
            className="pt-4 pb-0"
          />
        ) : null}
      </Panel>

      <Tabs
        variant="line"
        className="space-y-6"
        value={activeGroup}
        onValueChange={(value) => setActiveGroup(value as NotificationGroup)}
      >
        <TabsList>
          {groups.map(({ group }) => (
            <TabsTrigger key={group} value={group}>
              {groupLabel(group, intl)}
            </TabsTrigger>
          ))}
        </TabsList>
        {groups.map(({ group, items }) => (
          <TabsContent key={group} value={group}>
            <Panel surface={surface}>
              <MatrixHeaderRow />
              <div className="divide-y divide-border/50">
                {items.map((meta) => (
                  <MatrixRow
                    key={meta.type}
                    meta={meta}
                    matrix={preferences.matrix}
                    busy={busy}
                    onToggle={setCell}
                  />
                ))}
              </div>
            </Panel>
          </TabsContent>
        ))}
      </Tabs>
      {surface === 'admin' && !!preferences.workflows?.length && (
        <Panel surface={surface}>
          <h3 className="text-sm font-medium">
            {intl.formatMessage({
              id: 'portal.settings.notifications.workflows',
              defaultMessage: 'Workflows',
            })}
          </h3>
          {preferences.workflows.map(({ id, name }) => {
            const key = 'workflow.' + id
            return (
              <div
                key={id}
                id={id}
                className="flex items-center justify-between gap-4 py-2 text-sm"
              >
                <span>{name}</span>
                <Switch
                  aria-label={name}
                  checked={preferences.matrix?.[key]?.inApp !== false}
                  disabled={busy}
                  onCheckedChange={(checked) => {
                    const matrix = withoutWorkflows(preferences.matrix)
                    matrix[key] = { inApp: checked, email: checked }
                    save.mutate({ matrix })
                  }}
                />
              </div>
            )
          })}
        </Panel>
      )}
    </div>
  )
}

/** Admin sections sit in a card; the portal page is flat. */
function Panel({
  surface,
  divided,
  children,
}: {
  surface: 'admin' | 'portal'
  divided?: boolean
  children: React.ReactNode
}) {
  if (surface === 'admin') return <SettingsCard>{children}</SettingsCard>
  return <div className={divided ? 'pb-4 border-b border-border/50' : undefined}>{children}</div>
}

const MATRIX_GRID_COLS = 'grid-cols-[1fr_64px_64px]'

function MatrixHeaderRow() {
  const intl = useIntl()
  return (
    <div className={`grid ${MATRIX_GRID_COLS} items-center gap-3 pb-2`}>
      <span />
      <span className="text-center text-xs font-medium text-muted-foreground">
        {intl.formatMessage(CHANNEL_LABELS.inApp)}
      </span>
      <span className="text-center text-xs font-medium text-muted-foreground">
        {intl.formatMessage(CHANNEL_LABELS.email)}
      </span>
    </div>
  )
}

function MatrixRow({
  meta,
  matrix,
  busy,
  onToggle,
}: {
  meta: NotificationTypeMeta
  matrix: NotificationMatrix | undefined
  busy: boolean
  onToggle: (type: string, channel: NotificationChannel, checked: boolean) => void
}) {
  const intl = useIntl()
  const inAppChecked = matrix?.[meta.type]?.inApp ?? true
  const emailChecked = matrix?.[meta.type]?.email ?? true
  const translated = TYPE_LABELS[meta.type] ?? ADMIN_TYPE_LABELS[meta.type]
  const label = translated ? intl.formatMessage(translated.label) : meta.label
  const description = translated ? intl.formatMessage(translated.description) : meta.description

  return (
    <div className={`grid ${MATRIX_GRID_COLS} items-center gap-3 py-3`}>
      <div className="min-w-0 pe-2">
        <p className="text-sm font-medium">{label}</p>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      <div className="flex justify-center">
        {deliversOn(meta, 'inApp') && (
          <Switch
            aria-label={`${label} - ${intl.formatMessage(CHANNEL_LABELS.inApp)}`}
            checked={inAppChecked}
            onCheckedChange={(checked) => onToggle(meta.type, 'inApp', checked)}
            disabled={busy}
          />
        )}
      </div>
      <div className="flex justify-center">
        {deliversOn(meta, 'email') && (
          <Switch
            aria-label={`${label} - ${intl.formatMessage(CHANNEL_LABELS.email)}`}
            checked={emailChecked}
            onCheckedChange={(checked) => onToggle(meta.type, 'email', checked)}
            disabled={busy}
          />
        )}
      </div>
    </div>
  )
}
