import { expect, it, vi } from 'vitest'
import { syncGitHubWebhookEvents } from '../github-connection'

const record = vi.hoisted(() => vi.fn(async () => {}))
const db = vi.hoisted(() => {
  const handle = {
    execute: async () => [],
    transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(handle),
    query: {
      integrations: {
        findFirst: async () => ({
          id: 'integration_1',
          secrets: 'sealed',
          config: { channelId: 'repo', externalWebhookId: '1' },
        }),
      },
    },
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  }
  return handle
})
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db,
}))
vi.mock('@/lib/server/integrations/encryption', () => ({
  decryptSecrets: () => ({ accessToken: 'test' }),
}))
vi.mock('@/integrations/github/server/webhook-registration', () => ({
  registerGitHubWebhook: vi.fn(),
  findGitHubWebhookByUrl: vi.fn(),
  patchGitHubWebhook: async () => {},
}))
vi.mock('@/lib/server/integrations/webhook-registration', () => ({
  buildWebhookCallbackUrl: () => 'https://example.test',
  generateWebhookSecret: () => 'test',
  storeWebhookIds: async () => {
    throw new Error('Failed query: select $1\nparams: private-9fb4')
  },
  clearIntegrationLastError: vi.fn(),
  recordIntegrationLastError: record,
}))

it('omits bound values when saving webhook identifiers fails', async () => {
  await expect(syncGitHubWebhookEvents()).rejects.toThrow('private-9fb4')
  expect(record).toHaveBeenCalledWith('integration_1', 'Webhook update failed: Database error', db)
})
