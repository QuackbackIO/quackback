import { db, eq, integrations } from '@/lib/server/db'
import { getIntegration } from './index'
import { withIntegrationReadAuth } from './token-refresh'
import type { ExternalStatusItem, RemoteItemMatch } from './types'

async function lookup<T>(
  provider: string,
  read: (args: { accessToken: string; config: Record<string, unknown> }) => Promise<T[]>
) {
  const row = await db.query.integrations.findFirst({
    where: eq(integrations.integrationType, provider),
  })
  if (!row?.secrets || row.status !== 'active') return []
  return withIntegrationReadAuth(row.id, ({ accessToken, config }) =>
    accessToken ? read({ accessToken, config }) : Promise.resolve([])
  )
}
export async function externalStatuses(provider: string): Promise<ExternalStatusItem[]> {
  const read = getIntegration(provider)?.listExternalStatuses
  return read ? lookup(provider, read) : []
}
export async function searchIssues(provider: string, query: string): Promise<RemoteItemMatch[]> {
  const search = getIntegration(provider)?.externalLinks?.search
  return search ? lookup(provider, (auth) => search({ ...auth, query })) : []
}
