import { useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { AnalyticsBarList } from './analytics-bar-list'
import { AnalyticsEmpty, RestrictedRanking } from './analytics-empty'

interface TopPostsProps {
  redacted?: boolean
  posts: Array<{
    rank: number
    postId: string
    title: string
    voteCount: number
    commentCount: number
    boardName: string | null
    statusName: string | null
  }>
}

export function AnalyticsTopPosts({ posts, redacted }: TopPostsProps) {
  const intl = useIntl()
  if (redacted) return <RestrictedRanking />
  if (posts.length === 0) {
    return (
      <AnalyticsEmpty
        message={intl.formatMessage({
          id: 'admin.analytics.topPosts.empty',
          defaultMessage: 'No posts in this period',
        })}
      />
    )
  }

  return (
    <AnalyticsBarList
      header={{
        label: intl.formatMessage({
          id: 'admin.analytics.topPosts.headerPost',
          defaultMessage: 'Post',
        }),
        value: intl.formatMessage({
          id: 'admin.analytics.topPosts.headerVotes',
          defaultMessage: 'Votes',
        }),
      }}
      rows={posts.map((post) => ({
        key: post.postId,
        value: post.voteCount,
        label: (
          <Link
            to="/admin/feedback"
            search={{ post: post.postId }}
            className="transition-colors hover:text-primary"
          >
            {post.title}
          </Link>
        ),
      }))}
    />
  )
}
