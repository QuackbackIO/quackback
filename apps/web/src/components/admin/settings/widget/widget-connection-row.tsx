import { useIntl, type IntlShape } from 'react-intl'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { StateBadge } from '@/components/shared/state-badge'
import { WidgetLastDetected } from '@/components/admin/settings/widget/widget-last-detected'
import { isLocalWidgetOrigin, widgetInstallPresence } from '@/lib/shared/widget/widget-origin'

export interface WidgetConnectionStatus {
  hasWidgetInstalled?: boolean
  widgetOriginHost?: string | null
  widgetLastDetectedAt?: string | null
  widgetSdkVersion?: string | null
  currentWidgetSdkVersion?: string
  widgetSdkNeedsUpdate?: boolean
}

/**
 * Where the widget's first request came from. The host is browser-controlled
 * evidence, never a claim that it is the workspace's own site.
 */
function originWords(intl: IntlShape, host: string | null | undefined): string {
  if (!host)
    return intl.formatMessage({
      id: 'admin.settings.widget.connectionRow.originUnknown',
      defaultMessage: 'A request from an external page reached the widget.',
    })
  if (isLocalWidgetOrigin(host))
    return intl.formatMessage({
      id: 'admin.settings.widget.connectionRow.originLocal',
      defaultMessage: 'First request came from a local page.',
    })
  return intl.formatMessage(
    {
      id: 'admin.settings.widget.connectionRow.originHost',
      defaultMessage: 'First request came from {host}.',
    },
    { host }
  )
}

/**
 * The widget's install state as one setting row: a Connected badge once it
 * loads on a page and is visible, Needs attention when it is hidden or
 * outdated, and no badge before it has been seen.
 */
export function WidgetConnectionRow({
  label,
  status,
  enabled,
  waiting,
}: {
  label: string
  status: WidgetConnectionStatus
  /** The "Show on your website" switch. */
  enabled: boolean
  /** Before the first request, say the page is waiting for it instead. */
  waiting?: boolean
}) {
  const intl = useIntl()
  const installed = Boolean(status.hasWidgetInstalled)
  const presence = widgetInstallPresence({
    connected: installed,
    enabled,
    originHost: status.widgetOriginHost,
  })
  const needsUpdate = installed && Boolean(status.widgetSdkNeedsUpdate)

  const origin = originWords(intl, status.widgetOriginHost)
  const description = needsUpdate
    ? intl.formatMessage(
        {
          id: 'admin.settings.widget.connectionRow.sdkUpdate',
          defaultMessage: 'Installed SDK {installed}. Update your embed to {latest}.',
        },
        {
          installed:
            status.widgetSdkVersion?.trim() ||
            intl.formatMessage({
              id: 'admin.settings.widget.connectionRow.sdkUnknown',
              defaultMessage: 'unknown',
            }),
          latest:
            status.currentWidgetSdkVersion?.trim() ||
            intl.formatMessage({
              id: 'admin.settings.widget.connectionRow.sdkLatest',
              defaultMessage: 'the latest SDK',
            }),
        }
      )
    : presence.tone === 'idle'
      ? intl.formatMessage({
          id: 'admin.settings.widget.connectionRow.notOnSite',
          defaultMessage: 'Not on your site yet',
        })
      : presence.tone === 'detected'
        ? intl.formatMessage(
            {
              id: 'admin.settings.widget.connectionRow.hidden',
              defaultMessage: '{origin} Turn on Show on your website so visitors can see it.',
            },
            { origin }
          )
        : origin

  let control: React.ReactNode = null
  if (needsUpdate || presence.tone === 'detected') control = <StateBadge state="attention" />
  else if (presence.tone === 'live') control = <StateBadge state="connected" />
  else if (waiting)
    control = <ArrowPathIcon className="size-4 animate-spin text-muted-foreground" />

  return (
    <SettingRow
      label={label}
      description={
        waiting && presence.tone === 'idle' ? (
          intl.formatMessage({
            id: 'admin.settings.widget.connectionRow.waiting',
            defaultMessage: 'Waiting for the widget to load…',
          })
        ) : (
          <>
            {description}
            {installed && status.widgetLastDetectedAt && (
              <>
                {' '}
                <WidgetLastDetected at={status.widgetLastDetectedAt} inline />
              </>
            )}
          </>
        )
      }
      control={control}
    />
  )
}
