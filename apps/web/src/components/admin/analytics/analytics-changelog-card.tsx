import { useIntl } from 'react-intl'
import { AnalyticsBarList } from './analytics-bar-list'
import { AnalyticsEmpty } from './analytics-empty'

interface ChangelogCardProps {
  topEntries: Array<{ id: string; title: string; viewCount: number }>
}

export function AnalyticsChangelogCard({ topEntries }: ChangelogCardProps) {
  const intl = useIntl()
  if (topEntries.length === 0) {
    return (
      <AnalyticsEmpty
        message={intl.formatMessage({
          id: 'admin.analytics.changelogEntries.empty',
          defaultMessage: 'No changelog entries yet',
        })}
      />
    )
  }

  return (
    <AnalyticsBarList
      header={{
        label: intl.formatMessage({
          id: 'admin.analytics.changelogEntries.headerEntry',
          defaultMessage: 'Entry',
        }),
        value: intl.formatMessage({
          id: 'admin.analytics.changelogEntries.headerViews',
          defaultMessage: 'Views',
        }),
      }}
      rows={topEntries.map((entry) => ({
        key: entry.id,
        label: entry.title,
        value: entry.viewCount,
      }))}
    />
  )
}
