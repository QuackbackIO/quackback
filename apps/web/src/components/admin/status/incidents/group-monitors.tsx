/**
 * A group's shared incident on the Incidents screens and the Overview: the
 * other monitors of the group beside the one it is named after ("Also down",
 * "Up again"), and the affected monitors a Post shows.
 */
import type { ReactNode } from 'react'
import type { IntlShape } from 'react-intl'
import { useIntl } from 'react-intl'
import type { StatusNotPostedIncident } from '@/lib/client/queries/status'
import { Written } from '@/components/shared/written'
import { dotLine, writtenName } from '../written-parts'

type Group = NonNullable<StatusNotPostedIncident['group']>
type GroupMonitor = Group['monitors'][number]

const stillDown = (m: GroupMonitor) => m.state === 'not_posted' && m.endedAt === null

/**
 * "Also down: Cards health · Up again: Refunds health": the group's monitors
 * other than the one the incident is named after, by Friendly name.
 */
export function groupMonitorsLine(
  intl: IntlShape,
  group: Group | null,
  leadDowntimeId: string
): ReactNode {
  if (!group) return null
  const others = group.monitors.filter((m) => m.downtimeId !== leadDowntimeId)
  const down = others.filter(stillDown).map((m) => writtenName(m.monitorName))
  const up = others.filter((m) => m.endedAt !== null).map((m) => writtenName(m.monitorName))
  return dotLine([
    down.length > 0
      ? intl.formatMessage(
          { id: 'admin.status.incidents.alsoDown', defaultMessage: 'Also down: {names}' },
          { names: intl.formatList(down, { type: 'conjunction' }) }
        )
      : null,
    up.length > 0
      ? intl.formatMessage(
          { id: 'admin.status.incidents.upAgainList', defaultMessage: 'Up again: {names}' },
          { names: intl.formatList(up, { type: 'conjunction' }) }
        )
      : null,
  ])
}

/** The Affected monitors of a group's shared incident: Name on status page, Friendly name under it. */
export function GroupAffectedMonitors({ group }: { group: Group }) {
  const intl = useIntl()
  const listed = group.monitors.filter((m) => m.state !== 'dismissed')
  return (
    <ul data-group-monitors="" className="space-y-1">
      {listed.map((m) => (
        <li key={m.downtimeId}>
          <Written>{m.publicName}</Written>
          {m.endedAt !== null && (
            <span className="ms-1.5 text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.incidents.upAgain',
                defaultMessage: 'Up again',
              })}
            </span>
          )}
          {m.publicName !== m.monitorName && (
            <span className="block text-xs text-muted-foreground">{m.monitorName}</span>
          )}
        </li>
      ))}
    </ul>
  )
}
