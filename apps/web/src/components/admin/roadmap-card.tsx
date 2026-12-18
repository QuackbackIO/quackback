import { memo } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { ChevronUpIcon, Squares2X2Icon, CalendarIcon } from '@heroicons/react/24/solid'
import { Badge } from '@/components/ui/badge'
import { formatMonthYear } from '@/lib/shared/utils'
import type { RoadmapViewPost } from '@/lib/shared/types'

interface RoadmapCardProps {
  post: RoadmapViewPost
  placementId: string
  onClick?: () => void
}

export const RoadmapCard = memo(function RoadmapCard({
  post,
  placementId,
  onClick,
}: RoadmapCardProps) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: post.id,
    data: { type: 'Task', post, placementId },
  })

  return (
    <div
      ref={setNodeRef}
      onClick={onClick}
      style={{ opacity: isDragging ? 0.4 : 1 }}
      className="flex bg-card rounded-lg border border-border/50 shadow-sm cursor-pointer hover:bg-card/80 transition-opacity duration-150"
      {...attributes}
      {...listeners}
    >
      <CardContent post={post} />
    </div>
  )
})

function CardContent({ post }: { post: RoadmapViewPost }) {
  const etaLabel = formatMonthYear(post.eta)
  return (
    <>
      <div className="flex flex-col items-center justify-center w-14 shrink-0 border-e border-border/50 text-muted-foreground">
        <ChevronUpIcon className="h-4 w-4" />
        <span className="text-sm font-semibold text-foreground">{post.voteCount}</span>
      </div>
      <div className="flex-1 min-w-0 p-4">
        <p dir="auto" className="text-sm font-medium text-foreground line-clamp-2 leading-snug">
          {post.title}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1">
          <Badge variant="secondary" className="text-xs inline-flex items-center gap-0.5">
            <Squares2X2Icon className="h-3 w-3 text-muted-foreground/40" />
            <span dir="auto">{post.board.name}</span>
          </Badge>
          {etaLabel && (
            <Badge variant="secondary" className="text-xs inline-flex items-center gap-0.5">
              <CalendarIcon className="h-3 w-3 text-muted-foreground/40" />
              {etaLabel}
            </Badge>
          )}
        </div>
      </div>
    </>
  )
}

export function RoadmapCardOverlay({ post }: { post: RoadmapViewPost }) {
  return (
    <div className="flex bg-card rounded-lg border border-border/50 shadow-lg cursor-grabbing w-[320px]">
      <CardContent post={post} />
    </div>
  )
}
