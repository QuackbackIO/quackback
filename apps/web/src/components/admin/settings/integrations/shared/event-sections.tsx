import type { ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { IntegrationSection } from '../integration-section'
import { PROVIDER_WORDS } from '../provider-words'
import { eventArea, eventAreas } from './event-areas'

type Event = { id: string; label: string; description: string }

export function EventSections<T extends Event>({
  events,
  active,
  renderControl,
  feedback,
}: {
  events: T[]
  active: (event: T) => boolean
  renderControl: (event: T) => ReactNode
  feedback?: ReactNode
}) {
  const intl = useIntl()
  return eventAreas.map((area) => {
    const rows = events.filter((event) => eventArea(event.id) === area)
    if (!rows.length) return null
    const selected = rows.filter(active)
    const summary =
      selected.length === 1
        ? selected[0].label
        : [intl.formatMessage(PROVIDER_WORDS.events), intl.formatNumber(selected.length)].join(' ')
    return (
      <IntegrationSection key={area} area={area} summary={summary}>
        {area === 'feedback' && feedback}
        <div className="divide-y divide-border/60">
          {rows.map((event, i) => {
            const team = event.id.startsWith('status.monitor_')
            const newGroup =
              area === 'status' &&
              (i === 0 || team !== rows[i - 1].id.startsWith('status.monitor_'))
            return (
              <div key={event.id} className="py-3 first:pt-0 last:pb-0">
                {newGroup && (
                  <h3 className="mb-3 text-xs font-semibold text-muted-foreground">
                    {intl.formatMessage(
                      team
                        ? {
                            id: 'admin.settings.integrations.area.team',
                            defaultMessage: 'Team alerts',
                          }
                        : {
                            id: 'admin.settings.integrations.area.public',
                            defaultMessage: 'Public updates',
                          }
                    )}
                  </h3>
                )}
                <div
                  title={event.description}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
                >
                  <div className="min-w-0 flex-[1_1_13rem]">
                    <p className="text-sm font-medium">{event.label}</p>
                    <p className="text-xs text-muted-foreground">{event.description}</p>
                  </div>
                  {renderControl(event)}
                </div>
              </div>
            )
          })}
        </div>
      </IntegrationSection>
    )
  })
}
