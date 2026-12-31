import { Suspense, useState } from 'react'
import { lazyWidgetView } from './lazy-widget-view'
import type { PostAttachmentsProps } from '@/components/shared/files/post-attachments'

// Keep the cards out of posts without files. A remount after a failed download
// needs a fresh lazy component for both post and comment attachments.
function createPostAttachments() {
  return lazyWidgetView(() =>
    import('@/components/shared/files/post-attachments').then((m) => ({
      default: m.PostAttachments,
    }))
  )
}

export function WidgetPostAttachments(
  props: Omit<PostAttachmentsProps, 'drawFromLinks' | 'compact'>
) {
  const [PostAttachments] = useState(createPostAttachments)
  return (
    <Suspense fallback={null}>
      <PostAttachments {...props} drawFromLinks compact />
    </Suspense>
  )
}
