import { renderInEnglish } from '@/test/english-intl'
// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { screen, cleanup } from '@testing-library/react'
import { FilterList, StatusFilterList } from '../single-select-filter-list'

afterEach(cleanup)

describe('FilterList counts', () => {
  it('renders a count next to each item when counts are provided', () => {
    renderInEnglish(
      <FilterList
        items={[
          { id: 'responded', name: 'Responded' },
          { id: 'unresponded', name: 'Unresponded' },
        ]}
        selectedIds={[]}
        onSelect={() => {}}
        counts={{ responded: 4, unresponded: 12 }}
      />
    )

    expect(screen.getByRole('option', { name: 'Responded, 4' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Unresponded, 12' })).toBeInTheDocument()
  })

  it('hides counts while they are still loading', () => {
    renderInEnglish(
      <FilterList
        items={[{ id: 'deleted', name: 'Deleted posts' }]}
        selectedIds={[]}
        onSelect={() => {}}
      />
    )

    expect(screen.getByRole('option', { name: 'Deleted posts' })).toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('shows 0 when a loaded counts map has no entry for the item', () => {
    renderInEnglish(
      <FilterList
        items={[{ id: 'deleted', name: 'Deleted posts' }]}
        selectedIds={[]}
        onSelect={() => {}}
        counts={{}}
      />
    )

    expect(screen.getByRole('option', { name: 'Deleted posts, 0' })).toBeInTheDocument()
  })

  it('forwards a click to onSelect', async () => {
    const onSelect = vi.fn()
    renderInEnglish(
      <FilterList
        items={[{ id: 'responded', name: 'Responded' }]}
        selectedIds={[]}
        onSelect={onSelect}
        counts={{ responded: 1 }}
      />
    )

    screen.getByRole('option', { name: 'Responded, 1' }).click()
    expect(onSelect).toHaveBeenCalledWith('responded', false)
  })
})

describe('StatusFilterList counts', () => {
  it('shows the status name and count', () => {
    renderInEnglish(
      <StatusFilterList
        statuses={[{ id: 's1', slug: 'open', name: 'Open', color: '#3b82f6' }]}
        selectedSlugs={[]}
        onSelect={() => {}}
        counts={{ open: 8 }}
      />
    )

    expect(screen.getByRole('option', { name: 'Open, 8' })).toBeInTheDocument()
    expect(screen.getByText('Open')).toBeInTheDocument()
    expect(screen.getByText('8')).toBeInTheDocument()
  })
})

describe('FilterList names on a right-to-left page', () => {
  it('keeps a name in its own direction inside a block that follows the page side', () => {
    renderInEnglish(
      <div dir="rtl">
        <FilterList
          items={[{ id: 'bugs', name: 'Bug Reports' }]}
          selectedIds={[]}
          onSelect={() => {}}
        />
      </div>
    )
    const name = screen.getByText('Bug Reports')
    expect(name.getAttribute('dir')).toBe('auto')
    // A block that stretches across the row and has its own direction lines
    // a Latin name up with the row's left edge, away from its icon.
    const row = name.parentElement as HTMLElement
    expect(row.className).toContain('flex-1')
    expect(row.hasAttribute('dir')).toBe(false)
    expect(name.className).not.toContain('flex-1')
  })
})
