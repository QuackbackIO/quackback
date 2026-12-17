/**
 * Changelog Mutations
 *
 * Mutation hooks for changelog CRUD operations.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChangelogId } from '@quackback/ids'
import {
  createChangelogFn,
  updateChangelogFn,
  deleteChangelogFn,
  getChangelogFn,
} from '@/lib/server/functions/changelog'
import { changelogKeys } from '@/lib/client/queries/changelog'
import type { CreateChangelogInput, UpdateChangelogInput } from '@/lib/shared/schemas/changelog'

/**
 * Create a new changelog entry
 */
export function useCreateChangelog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreateChangelogInput) => createChangelogFn({ data: input }),
    onSuccess: (_data, input) => {
      if (input.publishState.type === 'published') announceShipMoment()
      // Invalidate all changelog lists to refetch with new entry
      queryClient.invalidateQueries({ queryKey: changelogKeys.lists() })
      // Also invalidate public lists in case it was published
      queryClient.invalidateQueries({ queryKey: changelogKeys.public() })
    },
  })
}

/**
 * Update an existing changelog entry
 */
export function useUpdateChangelog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: UpdateChangelogInput) => updateChangelogFn({ data: input }),
    onSuccess: (data, input) => {
      // A save of an entry already out carries its publish date; a first publish does not.
      if (input.publishState?.type === 'published' && !input.publishState.publishAt) {
        announceShipMoment()
      }
      const id = data.id as ChangelogId
      // Update the detail cache with new data
      queryClient.setQueryData(changelogKeys.detail(id), data)
      // Invalidate lists in case status or title changed
      queryClient.invalidateQueries({ queryKey: changelogKeys.lists() })
      // Also invalidate public lists in case publish state changed
      queryClient.invalidateQueries({ queryKey: changelogKeys.public() })
    },
  })
}

function isMissingEntry(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'CHANGELOG_NOT_FOUND'
  )
}

async function deleteEntry(id: ChangelogId) {
  try {
    const result = await deleteChangelogFn({ data: { id } })
    if (result?.success !== true) throw new Error('Unconfirmed changelog deletion')
    return result
  } catch (error) {
    if (isMissingEntry(error)) return { success: true }
    // Keep a definite refusal even if someone else deletes the same entry.
    const status = (error as { statusCode?: unknown } | null)?.statusCode
    if (typeof status === 'number' && status >= 400 && status < 500) throw error

    // A disconnect can hide a committed delete. Only a typed answer about
    // this entry confirms it is gone. Don't retry the write or trust a generic 404.
    try {
      await getChangelogFn({ data: { id } })
    } catch (readError) {
      if (isMissingEntry(readError)) return { success: true }
    }
    throw error
  }
}

/**
 * Delete a changelog entry
 */
export function useDeleteChangelog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: deleteEntry,
    onSuccess: (_data, id) => {
      // Remove from detail cache
      queryClient.removeQueries({ queryKey: changelogKeys.detail(id) })
      // Invalidate lists to remove the deleted entry
      queryClient.invalidateQueries({ queryKey: changelogKeys.lists() })
      // Also invalidate public lists
      queryClient.invalidateQueries({ queryKey: changelogKeys.public() })
    },
  })
}

/**
 * A ship moment, for the one-time GitHub star prompt (see lib/client/ship-moment.ts,
 * whose event name this repeats). Dispatched inline so these mutations, which
 * portal pages load too, pull in no extra module.
 */
function announceShipMoment(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('quackback:ship-moment'))
}
