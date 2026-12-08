import { useEffect } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { MapIcon } from '@heroicons/react/24/solid'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import { Card, CardContent } from '@/components/ui/card'
import {
  usePublicRoadmaps,
  useRoadmapDateBuckets,
  type RoadmapView,
} from '@/lib/client/hooks/use-roadmaps-query'
import { useSegments } from '@/lib/client/hooks/use-segments-queries'
import { usePillsScroll } from '@/lib/client/hooks/use-pills-scroll'
import { portalQueries } from '@/lib/client/queries/portal'
import { roadmapToSelect } from '@/lib/shared/roadmap-config'
import { RoadmapColumn } from './roadmap-column'
import {
  PublicRoadmapFiltersBar,
  PublicRoadmapToolbarFilterButton,
} from './public-roadmap-filters-bar'
import { PublicRoadmapToolbar } from './public-roadmap-toolbar'
import { RoadmapTabs } from './roadmap-tabs'
import { usePublicRoadmapFilters } from './use-public-roadmap-filters'
import { usePublicRoadmapSelection } from './use-public-roadmap-selection'

interface RoadmapBoardProps {
  initialRoadmaps?: RoadmapView[]
  initialSelectedRoadmapId?: string | null
  isTeamMember?: boolean
}

export function RoadmapBoard({
  initialRoadmaps,
  initialSelectedRoadmapId,
  isTeamMember,
}: RoadmapBoardProps): React.ReactElement {
  const intl = useIntl()
  const { selectedRoadmapId, setSelectedRoadmap } = usePublicRoadmapSelection()
  const { data: roadmaps } = usePublicRoadmaps({ enabled: !initialRoadmaps })
  const columnsScroll = usePillsScroll()

  const { filters, setFilters, clearFilters, toggleBoard, toggleTag, toggleSegment } =
    usePublicRoadmapFilters()

  const { data: boards } = useSuspenseQuery(portalQueries.boards())
  const { data: tags } = useSuspenseQuery(portalQueries.tags())
  // Segments are admin/member-only — anonymous viewers can't filter on them.
  const { data: segments } = useSegments({ enabled: !!isTeamMember })

  const availableRoadmaps = initialRoadmaps ?? roadmaps ?? []
  // A ?roadmap= id the viewer cannot see (hidden, deleted, mistyped) falls
  // back to the first roadmap they can, rather than an empty board.
  const selectedRoadmap = roadmapToSelect(
    availableRoadmaps,
    selectedRoadmapId ?? initialSelectedRoadmapId
  )
  const effectiveSelectedId = selectedRoadmap?.id ?? null
  const { data: dateBuckets = [] } = useRoadmapDateBuckets(
    (effectiveSelectedId ?? 'roadmap_00000000000000000000000000') as `roadmap_${string}`,
    { public: true, enabled: selectedRoadmap?.type === 'date' }
  )
  const columns =
    selectedRoadmap?.type === 'date'
      ? dateBuckets.map((bucket) => ({
          id: bucket.id,
          statusId: undefined,
          bucketId: bucket.id,
          name: bucket.label,
          icon: null,
          color: bucket.noEta ? '#6b7280' : '#3b82f6',
        }))
      : (selectedRoadmap?.columns ?? []).map((column) => ({
          id: column.id,
          statusId: column.statusId,
          bucketId: undefined,
          name: column.name,
          icon: column.icon,
          color: column.color,
        }))

  useEffect(() => {
    if (effectiveSelectedId && selectedRoadmapId !== effectiveSelectedId) {
      setSelectedRoadmap(effectiveSelectedId)
    }
  }, [effectiveSelectedId, selectedRoadmapId, setSelectedRoadmap])

  if (availableRoadmaps.length === 0) {
    return (
      <div className="flex items-center justify-center py-16 animate-in fade-in duration-200 fill-mode-backwards">
        <div className="text-center">
          <MapIcon className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-medium text-foreground">
            {intl.formatMessage({
              id: 'portal.roadmap.empty.title',
              defaultMessage: 'No roadmaps available',
            })}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'portal.roadmap.empty.description',
              defaultMessage: "Check back later to see what we're working on.",
            })}
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-4">
      {availableRoadmaps.length > 1 && (
        <div className="space-y-2">
          <RoadmapTabs
            roadmaps={availableRoadmaps}
            selectedId={effectiveSelectedId}
            onSelect={setSelectedRoadmap}
          />
          {selectedRoadmap?.description && (
            <Card className="border-none">
              <CardContent className="py-3 px-4">
                <p className="text-sm text-muted-foreground">{selectedRoadmap.description}</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <PublicRoadmapToolbar
        currentSort={filters.sort ?? 'votes'}
        onSortChange={(sort) => setFilters({ sort })}
        currentSearch={filters.search}
        onSearchChange={(search) => setFilters({ search })}
        filterButton={
          <PublicRoadmapToolbarFilterButton
            boards={boards}
            tags={tags}
            segments={isTeamMember ? segments : undefined}
            onToggleBoard={toggleBoard}
            onToggleTag={toggleTag}
            onToggleSegment={isTeamMember ? toggleSegment : undefined}
          />
        }
      />

      <PublicRoadmapFiltersBar
        filters={filters}
        onFiltersChange={setFilters}
        onClearAll={clearFilters}
        boards={boards}
        tags={tags}
        segments={isTeamMember ? segments : undefined}
        onToggleBoard={toggleBoard}
        onToggleTag={toggleTag}
        onToggleSegment={isTeamMember ? toggleSegment : undefined}
      />

      {effectiveSelectedId && (
        <div className="relative flex-1 min-h-[24rem] sm:min-h-0">
          <div
            ref={columnsScroll.ref}
            className="flex gap-4 pb-4 h-full overflow-x-auto overflow-y-hidden scrollbar-none snap-x snap-mandatory"
          >
            {columns.map((column, index) => (
              <div
                key={column.id}
                className="snap-center sm:snap-start flex-1 min-w-[300px] lg:min-w-[256px] max-w-[350px] flex flex-col animate-in fade-in duration-200 fill-mode-backwards"
                style={{ animationDelay: `${index * 75}ms` }}
              >
                <RoadmapColumn
                  roadmapId={effectiveSelectedId as `roadmap_${string}`}
                  statusId={column.statusId}
                  bucketId={column.bucketId}
                  title={column.name}
                  icon={column.icon}
                  color={column.color}
                  filters={filters}
                />
              </div>
            ))}
          </div>

          {columnsScroll.canScrollLeft && (
            <button
              type="button"
              onClick={() => columnsScroll.scrollBy(-320)}
              aria-label={intl.formatMessage({
                id: 'portal.roadmap.columns.scrollLeft',
                defaultMessage: 'Scroll columns left',
              })}
              className="absolute start-0 top-0 bottom-4 flex items-center ps-1 pe-10 bg-gradient-to-r from-background/70 to-transparent z-10"
            >
              <ChevronLeftIcon className="rtl:-scale-x-100 w-5 h-5 text-muted-foreground" />
            </button>
          )}
          {columnsScroll.canScrollRight && (
            <button
              type="button"
              onClick={() => columnsScroll.scrollBy(320)}
              aria-label={intl.formatMessage({
                id: 'portal.roadmap.columns.scrollRight',
                defaultMessage: 'Scroll columns right',
              })}
              className="absolute end-0 top-0 bottom-4 flex items-center pe-1 ps-10 bg-gradient-to-l from-background/70 to-transparent z-10"
            >
              <ChevronRightIcon className="rtl:-scale-x-100 w-5 h-5 text-muted-foreground" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
