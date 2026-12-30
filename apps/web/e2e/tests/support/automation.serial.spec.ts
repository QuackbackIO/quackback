/** Reordering sends every customer-facing workflow ID. None can be deleted mid-drag. */
import { waitForHydration } from '../../utils/helpers'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { uuidOf } from '../../support/api-client'
import {
  conversationRow,
  emailConversation,
  markerChain,
  runsFor,
  waitForDispatch,
  withWorkflows,
} from '../../support/automation'

test(
  'WFL-09 with two live workflows on one trigger only the first in order runs; reordering flips it',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    test.setTimeout(90_000)
    const action = (priority: string) => [
      { id: 'p', type: 'action', action: { type: 'set_priority', priority } },
    ]
    await withWorkflows(
      [
        {
          name: `First ${marker}`,
          class: 'customer_facing',
          triggerType: 'message.created',
          sortOrder: 1,
          live: true,
          graph: markerChain(marker, action('low')),
        },
        {
          name: `Second ${marker}`,
          class: 'customer_facing',
          triggerType: 'message.created',
          sortOrder: 2,
          live: true,
          graph: markerChain(marker, action('urgent')),
        },
      ],
      async ([first, second]) => {
        const one = await emailConversation(
          request,
          `${marker}-1@customers.example`,
          `One ${marker}`
        )
        await waitForDispatch(one, 'message.created', 'succeeded', `One ${marker}`)
        expect((await runsFor(one, first)).map((r) => r.state)).toEqual(['done'])
        expect(await runsFor(one, second)).toHaveLength(0)
        expect((await conversationRow(one)).priority).toBe('low')

        const admin = await asPerson('admin')
        await admin.goto('/admin/settings/workflows')
        const handle = (name: string) =>
          admin.getByRole('button', { name: `Reorder ${name} ${marker}`, exact: true })
        await waitForHydration(handle('Second'))
        const rows = admin.locator(
          `[data-workflow-row="${first}"], [data-workflow-row="${second}"]`
        )
        await expect(rows.first()).toHaveAttribute('data-workflow-row', first)
        await handle('Second').dragTo(handle('First'))
        await expect(rows.first()).toHaveAttribute('data-workflow-row', second)
        await expect
          .poll(async () => {
            const [row] = await supportDb()`SELECT id FROM workflows
            WHERE id IN (${uuidOf(first)}, ${uuidOf(second)}) ORDER BY sort_order LIMIT 1`
            return row.id
          })
          .toBe(uuidOf(second))
        await admin.reload()
        await expect(rows.first()).toHaveAttribute('data-workflow-row', second)
        const two = await emailConversation(
          request,
          `${marker}-2@customers.example`,
          `Two ${marker}`
        )
        await waitForDispatch(two, 'message.created', 'succeeded', `Two ${marker}`)
        expect((await runsFor(two, second)).map((r) => r.state)).toEqual(['done'])
        expect(await runsFor(two, first)).toHaveLength(0)
        expect((await conversationRow(two)).priority).toBe('urgent')
      }
    )
  }
)
