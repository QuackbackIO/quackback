// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import userEvent from '@testing-library/user-event'
import { WorkflowFilters } from '../workflow-filters'

afterEach(cleanup)

const STATUSES = [
  { id: 'draft', label: 'Draft', count: 2 },
  { id: 'live', label: 'Live', count: 1 },
]
const TYPES = [
  { id: 'customer_facing', label: 'Customer-facing' },
  { id: 'background', label: 'Background' },
]

function setup(props: Partial<React.ComponentProps<typeof WorkflowFilters>> = {}) {
  const onStatus = vi.fn()
  const onType = vi.fn()
  renderInEnglish(
    <WorkflowFilters
      statuses={STATUSES}
      types={TYPES}
      status={null}
      type={null}
      onStatus={onStatus}
      onType={onType}
      {...props}
    />
  )
  return { onStatus, onType }
}

describe('WorkflowFilters', () => {
  it('offers one Filter button and no active chips while nothing is filtered', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Filter' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
  })

  it('shows counts and applies a status in one click', async () => {
    const { onStatus } = setup()
    expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Live 1' }))
    expect(onStatus).toHaveBeenCalledWith('live')
  })

  it('applies a type picked from the Filter menu', async () => {
    const { onType } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Background' }))
    expect(onType).toHaveBeenCalledWith('background')
  })

  it('shows active status and lets All clear the filter', async () => {
    const { onStatus } = setup({ status: 'live' })
    expect(screen.getByRole('button', { name: 'Live 1' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'All 3' }))
    expect(onStatus).toHaveBeenCalledWith(null)
  })
})
