// @vitest-environment happy-dom
/**
 * Multi-select in the feedback inbox: a row draws its checkbox only once the
 * pointer or focus reaches it (a loaded list carries no checkboxes), selecting
 * brings up the bulk bar, and a new filter, search or board clears the
 * selection rather than acting on posts the list no longer shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PostId } from '@quackback/ids'
import type { PostListItem, PostStatusEntity } from '@/lib/shared/db-types'
import type { InboxFilters } from '@/components/admin/feedback/use-inbox-filters'

vi.mock('@/components/public/post-card', () => ({
  PostCard: ({ id, title, onClick }: { id: string; title: string; onClick: () => void }) => (
    <button type="button" data-post-id={id} onClick={onClick}>
      {title}
    </button>
  ),
}))
vi.mock('@/components/admin/feedback/active-filters-bar', () => ({
  AddFilterButton: () => null,
  ActiveFiltersBar: () => null,
}))

const { FeedbackTableView } = await import('../feedback-table-view')

afterEach(cleanup)

function post(id: string, title: string): PostListItem {
  return {
    id: id as PostId,
    title,
    content: null,
    statusId: null,
    voteCount: 0,
    commentCount: 0,
    authorName: 'Author',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    board: { id: 'board_1', name: 'Board', slug: 'board' },
    tags: [],
  } as unknown as PostListItem
}

const POSTS = [post('post_a', 'Alpha'), post('post_b', 'Beta')]
const STATUSES = [] as PostStatusEntity[]
const client = new QueryClient()

function table(filters: InboxFilters) {
  return (
    <QueryClientProvider client={client}>
      <FeedbackTableView
        posts={POSTS}
        statuses={STATUSES}
        boards={[]}
        tags={[]}
        members={[]}
        filters={filters}
        onFiltersChange={() => {}}
        hasMore={false}
        isLoading={false}
        isLoadingMore={false}
        onNavigateToPost={() => {}}
        onLoadMore={() => {}}
        hasActiveFilters={false}
        onClearFilters={() => {}}
        onToggleStatus={() => {}}
        onToggleBoard={() => {}}
      />
    </QueryClientProvider>
  )
}

/** Reach a row the way the pointer does, then return its checkbox. */
function reach(title: string) {
  fireEvent.pointerEnter(screen.getByRole('button', { name: title }).closest('div')!.parentElement!)
  return screen.getByRole('checkbox', { name: `Select ${title}` })
}

describe('FeedbackTableView selection', () => {
  it('draws no checkbox until a row is reached', () => {
    render(table({ sort: 'newest' }))
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    reach('Alpha')
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
  })

  it('shows every checkbox and the bulk bar once a post is selected', async () => {
    render(table({ sort: 'newest' }))
    fireEvent.click(reach('Alpha'))

    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select Beta' })).not.toBeChecked()
    const bar = await screen.findByRole('toolbar', { name: 'Bulk actions' }, { timeout: 10_000 })
    expect(bar).toHaveTextContent('1 selected')
  })

  it('clears the selection when the filters, search or board change', async () => {
    const { rerender } = render(table({ sort: 'newest' }))
    fireEvent.click(reach('Alpha'))
    await screen.findByRole('toolbar', { name: 'Bulk actions' }, { timeout: 10_000 })

    rerender(table({ sort: 'newest', search: 'dark' }))
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).toBeNull())
    expect(screen.queryByRole('checkbox', { name: 'Select Alpha', checked: true })).toBeNull()

    // A rerender with the same filters keeps a selection.
    fireEvent.click(reach('Beta'))
    rerender(table({ sort: 'newest', search: 'dark' }))
    expect(screen.getByRole('checkbox', { name: 'Select Beta' })).toBeChecked()
  })
})
