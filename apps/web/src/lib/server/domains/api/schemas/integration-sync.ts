import { resource } from './resource'
import { conflictErrors, cursorListErrors } from './errors'
import { syncPage, syncReference, syncRecovery } from '../integration-sync-contract'
import { z } from 'zod'
const text = z.string(),
  maybe = text.nullable()
const item = z.object({
  id: z.uuid(),
  provider: text,
  direction: z.enum(['inbound', 'outbound']),
  kind: text,
  state: text,
  revision: z.number(),
  sourceType: text,
  sourceId: maybe,
  sourceTitle: maybe,
  destinationLabel: maybe,
  remoteDisplayId: maybe,
  attempts: z.number(),
  error: maybe,
  cancelRequested: z.boolean(),
  createdAt: text,
  updatedAt: text,
  actions: z.array(text),
})
const content = z.object({ title: text, content: text })

resource('/integration-sync', 'Integrations', {
  get: {
    summary: 'List visible sync operations for a connected provider',
    description:
      'Requires read:chat to see ticket and conversation operations. The cursor is for this provider and filter.',
    query: syncPage,
    errors: cursorListErrors,
    data: z.array(item),
  },
})
resource('/integration-sync/{operationId}', 'Integrations', {
  get: {
    summary: 'Inspect a sync operation, attempts and any conflict preview',
    data: z.object({
      item,
      preview: content.nullable(),
      remote: content.nullable(),
      attempts: z.array(
        z.object({
          id: z.uuid(),
          number: z.number(),
          state: text,
          error: maybe,
          startedAt: text,
          finishedAt: maybe,
        })
      ),
    }),
  },
})
resource('/integration-sync/{operationId}/verify', 'Integrations', {
  post: {
    summary: 'Verify an existing item in the connected account',
    body: syncReference,
    data: z.object({ title: text, externalId: text, externalDisplayId: maybe }),
  },
})
resource('/integration-sync/{operationId}/recover', 'Integrations', {
  post: {
    summary: 'Apply a recovery action to the reviewed revision',
    description:
      'Use a new actionId UUID per decision. Reuse it only to confirm that same decision. For link_existing, verify the reference first and supply its externalId as expectedRemoteId.',
    body: syncRecovery,
    errors: conflictErrors('SYNC_CHANGED'),
    data: z.object({ success: z.boolean() }),
  },
})
