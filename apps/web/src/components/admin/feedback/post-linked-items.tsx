'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PostId, PostExternalLinkId } from '@quackback/ids'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { externalLinksKeys } from '@/lib/client/hooks/use-post-external-links-query'
import {
  createPostIssueFn,
  linkPostIssueFn,
  searchPostIssuesFn,
  unlinkPostIssueFn,
  fetchPostTrackersFn,
} from '@/lib/server/functions/posts'
import type { PostExternalLink } from '@/lib/server/domains/posts/post.cascade-delete'
import { LinkedItems } from '@/components/admin/linked-items/linked-items'

interface Props {
  postId: PostId
  title: string
  links: PostExternalLink[]
  onDialogChange: (open: boolean) => void
}

export function PostLinkedItems({ postId, title, links, onDialogChange }: Props) {
  const qc = useQueryClient()
  const canSetStatus = usePermission(PERMISSIONS.POST_SET_STATUS)
  const canViewIntegrations = usePermission(PERMISSIONS.INTEGRATION_VIEW)
  const canEdit = canSetStatus && canViewIntegrations
  const { data: trackers = [] } = useQuery({
    queryKey: ['post-trackers', postId],
    queryFn: () => fetchPostTrackersFn({ data: { postId } }),
    enabled: canEdit,
    retry: false,
    staleTime: 30_000,
  })
  return (
    <LinkedItems
      key={postId}
      sourceId={postId}
      title={title}
      links={links}
      trackers={trackers}
      canEdit={canEdit}
      className="mt-4 rounded-xl border border-border/20 bg-card p-4 shadow-sm lg:me-4 lg:ms-1"
      onDialogChange={onDialogChange}
      onRefresh={() => void qc.invalidateQueries({ queryKey: externalLinksKeys.byPost(postId) })}
      onSearch={(input) => searchPostIssuesFn({ data: { postId, ...input } })}
      onLink={(input) => linkPostIssueFn({ data: { postId, ...input } })}
      onCreate={(input) => createPostIssueFn({ data: { postId, ...input } })}
      onUnlink={(id) => unlinkPostIssueFn({ data: { postId, linkId: id as PostExternalLinkId } })}
    />
  )
}
