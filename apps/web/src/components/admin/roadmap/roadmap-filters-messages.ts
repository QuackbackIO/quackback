import type { MessageDescriptor } from 'react-intl'

/** The words of roadmap-filters-bar.tsx, kept beside it. */
export const ROADMAP_FILTER_MESSAGES = {
  votes: { id: 'admin.roadmap.filters.sort.votes', defaultMessage: 'Votes' },
  newest: { id: 'admin.roadmap.filters.sort.newest', defaultMessage: 'Newest' },
  oldest: { id: 'admin.roadmap.filters.sort.oldest', defaultMessage: 'Oldest' },
  board: { id: 'admin.roadmap.filters.category.board', defaultMessage: 'Board' },
  tag: { id: 'admin.roadmap.filters.category.tag', defaultMessage: 'Tag' },
  segment: { id: 'admin.roadmap.filters.category.segment', defaultMessage: 'Segment' },
  chipBoard: { id: 'admin.roadmap.filters.chip.board', defaultMessage: 'Board:' },
  chipTag: { id: 'admin.roadmap.filters.chip.tag', defaultMessage: 'Tag:' },
  chipSegment: { id: 'admin.roadmap.filters.chip.segment', defaultMessage: 'Segment:' },
  search: { id: 'admin.roadmap.filters.search', defaultMessage: 'Search posts…' },
  back: { id: 'admin.roadmap.filters.back', defaultMessage: 'Back' },
  clearAll: { id: 'admin.roadmap.filters.clearAll', defaultMessage: 'Clear all' },
} satisfies Record<string, MessageDescriptor>

/** The roadmap list's sorts. */
export const ROADMAP_SORT_OPTIONS = [
  { value: 'votes', label: ROADMAP_FILTER_MESSAGES.votes },
  { value: 'newest', label: ROADMAP_FILTER_MESSAGES.newest },
  { value: 'oldest', label: ROADMAP_FILTER_MESSAGES.oldest },
]
