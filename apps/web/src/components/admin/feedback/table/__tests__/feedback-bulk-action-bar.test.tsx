import { renderInEnglish } from '@/test/english-intl'
// @vitest-environment happy-dom
/**
 * Coverage for the feedback inbox bulk-action bar: it surfaces while a
 * multi-selection is active and applies one status change to the whole target
 * set — picking a status reports the chosen status id to the caller (which fans
 * it out over the selection), and the clear control drops the selection.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PostStatusEntity } from '@/lib/shared/db-types'
import { BULK_POST_STATUS_MUTATION_KEY } from '@/lib/client/mutations/posts'

import { FeedbackBulkActionBar } from '../feedback-bulk-action-bar'

afterEach(cleanup)

const STATUSES = [
  { id: 'post_status_open', name: 'Open', slug: 'open', color: '#6b7280' },
  { id: 'post_status_planned', name: 'Planned', slug: 'planned', color: '#3b82f6' },
  { id: 'post_status_done', name: 'Done', slug: 'done', color: '#22c55e' },
] as unknown as PostStatusEntity[]

function renderBar(
  props: Partial<React.ComponentProps<typeof FeedbackBulkActionBar>> = {},
  client = new QueryClient()
) {
  return renderInEnglish(
    <FeedbackBulkActionBar
      count={3}
      statuses={STATUSES}
      pending={false}
      onClear={() => {}}
      onChangeStatus={() => {}}
      {...props}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }
  )
}

describe('FeedbackBulkActionBar', () => {
  it('shows the selection count', () => {
    renderBar()
    expect(screen.getByText('3 selected')).toBeInTheDocument()
  })

  it('reports the picked status id for the whole selection', async () => {
    const onChangeStatus = vi.fn()
    renderBar({ onChangeStatus })

    await userEvent.click(screen.getByRole('button', { name: /status/i }))
    await userEvent.click(await screen.findByText('Planned'))
    expect(onChangeStatus).toHaveBeenCalledWith('post_status_planned')
  })

  it('clears the selection from the dismiss control', async () => {
    const onClear = vi.fn()
    renderBar({ onClear })
    await userEvent.click(screen.getByRole('button', { name: /clear selection/i }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('disables the status trigger while a batch is in flight', () => {
    renderBar({ pending: true })
    expect(screen.getByRole('button', { name: /status/i })).toBeDisabled()
  })

  it('holds the status control while a bulk change is running, so a second cannot start', async () => {
    const client = new QueryClient()
    // A batch in flight that has not finished.
    void client
      .getMutationCache()
      .build(client, {
        mutationKey: BULK_POST_STATUS_MUTATION_KEY,
        mutationFn: () => new Promise(() => {}),
      })
      .execute(undefined)
    renderBar({}, client)
    expect(await screen.findByRole('button', { name: /status/i })).toBeDisabled()
  })

  it('refuses a selection over the cap: the status control is off and says why', () => {
    renderBar({ count: 201 })
    expect(screen.getByRole('button', { name: /status/i })).toBeDisabled()
    expect(screen.getByText('Select up to 200 posts')).toBeInTheDocument()
  })

  it('allows a selection at the cap', () => {
    renderBar({ count: 200 })
    expect(screen.getByRole('button', { name: /status/i })).toBeEnabled()
    expect(screen.queryByText('Select up to 200 posts')).toBeNull()
  })
})
