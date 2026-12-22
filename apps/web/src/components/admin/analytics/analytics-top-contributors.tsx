import { useIntl } from 'react-intl'
import { Avatar } from '@/components/ui/avatar'
import { AnalyticsBarList } from './analytics-bar-list'
import { AnalyticsEmpty, RestrictedRanking } from './analytics-empty'

interface TopContributorsProps {
  redacted?: boolean
  contributors: Array<{
    principalId: string
    displayName: string | null
    avatarUrl: string | null
    posts: number
    votes: number
    comments: number
    total: number
  }>
}

export function AnalyticsTopContributors({ contributors, redacted }: TopContributorsProps) {
  const intl = useIntl()
  if (redacted) return <RestrictedRanking />
  if (contributors.length === 0) {
    return (
      <AnalyticsEmpty
        message={intl.formatMessage({
          id: 'admin.analytics.topContributors.empty',
          defaultMessage: 'No contributor activity in this period',
        })}
      />
    )
  }

  return (
    <AnalyticsBarList
      header={{
        label: intl.formatMessage({
          id: 'admin.analytics.topContributors.headerContributor',
          defaultMessage: 'Contributor',
        }),
        value: intl.formatMessage({
          id: 'admin.analytics.topContributors.headerActivity',
          defaultMessage: 'Activity',
        }),
      }}
      rows={contributors.map((c) => ({
        key: c.principalId,
        value: c.total,
        leading: (
          <Avatar
            src={c.avatarUrl}
            name={c.displayName}
            className="relative size-5 shrink-0 text-xs"
          />
        ),
        label:
          c.displayName ??
          intl.formatMessage({
            id: 'admin.analytics.topContributors.anonymous',
            defaultMessage: 'Anonymous',
          }),
      }))}
    />
  )
}
