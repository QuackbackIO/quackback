import { useIntl, type MessageDescriptor } from 'react-intl'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { countryName, countryFlag } from '@/lib/shared/country'
import { AnalyticsBarList, type BarListRow } from './analytics-bar-list'
import { AnalyticsEmpty } from './analytics-empty'

type TopBreakdowns = Record<string, Array<{ label: string; count: number }>>

const PANELS: Array<{
  dimension: string
  title: MessageDescriptor
  header: MessageDescriptor
  format?: (label: string) => BarListRow['label']
}> = [
  {
    dimension: 'page',
    title: { id: 'admin.analytics.visitorPanels.pageTitle', defaultMessage: 'Top pages' },
    header: { id: 'admin.analytics.visitorPanels.pageHeader', defaultMessage: 'Page' },
  },
  {
    dimension: 'source',
    title: { id: 'admin.analytics.visitorPanels.sourceTitle', defaultMessage: 'Sources' },
    header: { id: 'admin.analytics.visitorPanels.sourceHeader', defaultMessage: 'Source' },
  },
  {
    dimension: 'country',
    title: { id: 'admin.analytics.visitorPanels.countryTitle', defaultMessage: 'Countries' },
    header: { id: 'admin.analytics.visitorPanels.countryHeader', defaultMessage: 'Country' },
    format: (code) => `${countryFlag(code)} ${countryName(code)}`,
  },
  {
    dimension: 'device',
    title: { id: 'admin.analytics.visitorPanels.deviceTitle', defaultMessage: 'Devices' },
    header: { id: 'admin.analytics.visitorPanels.deviceHeader', defaultMessage: 'Device' },
  },
  {
    dimension: 'browser',
    title: { id: 'admin.analytics.visitorPanels.browserTitle', defaultMessage: 'Browsers' },
    header: { id: 'admin.analytics.visitorPanels.browserHeader', defaultMessage: 'Browser' },
  },
  {
    dimension: 'os',
    title: { id: 'admin.analytics.visitorPanels.osTitle', defaultMessage: 'Operating systems' },
    header: { id: 'admin.analytics.visitorPanels.osHeader', defaultMessage: 'OS' },
  },
]

/** The breakdown grid: six visitor-ranked bar lists fed by the rollup
 *  snapshots (top 10 per dimension for the selected period + surface). */
export function AnalyticsVisitorPanels({ top }: { top: TopBreakdowns }) {
  const intl = useIntl()
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3 md:items-start">
      {PANELS.map(({ dimension, title, header, format }) => {
        const rows = top[dimension] ?? []
        return (
          <Card key={dimension}>
            <CardHeader>
              <CardTitle>{intl.formatMessage(title)}</CardTitle>
            </CardHeader>
            <CardContent className="max-h-[320px] overflow-y-auto scrollbar-thin">
              {rows.length === 0 ? (
                <AnalyticsEmpty
                  message={intl.formatMessage({
                    id: 'admin.analytics.visitorPanels.noData',
                    defaultMessage: 'No data for this period',
                  })}
                />
              ) : (
                <AnalyticsBarList
                  header={{
                    label: intl.formatMessage(header),
                    value: intl.formatMessage({
                      id: 'admin.analytics.visitorPanels.visitors',
                      defaultMessage: 'Visitors',
                    }),
                  }}
                  rows={rows.map((row) => ({
                    key: row.label,
                    label: format ? format(row.label) : row.label,
                    value: row.count,
                  }))}
                />
              )}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
