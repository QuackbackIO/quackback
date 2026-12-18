import { randomUUID } from 'node:crypto'
import type { IntegrationId } from '@quackback/ids'
import {
  db,
  eq,
  integrations,
  companyAttributeDefinitions,
  userAttributeDefinitions,
  sql,
} from '@/lib/server/db'
import { createUserAttribute } from '@/lib/server/domains/user-attributes/user-attribute.service'
import { createCompanyAttribute } from '@/lib/server/domains/company-attributes/company-attribute.service'
import { logger } from '@/lib/server/logger'
import {
  customerFieldInput,
  customerFields,
  storedCustomerFields,
  isCompanyColumn,
  type FieldSync,
  type FieldSyncInput,
} from '@/lib/shared/customer-fields'
import { getIntegration } from '../index'
import { withIntegrationReadAuth } from '../token-refresh'
import { installationIdentity, syncOperationKey, syncHash } from './identity'
import { queueSyncOperation, type SyncTransaction } from './ledger'
import { mergeCustomerPage } from './customer-matching'
import type { SyncOutcome, SyncOperation } from './types'

const log = logger.child({ component: 'customer-fields' })
const MANUAL_INTERVAL = 5 * 60_000
const DAILY_INTERVAL = 24 * 60 * 60_000
type Installation = Pick<
  typeof integrations.$inferSelect,
  'id' | 'integrationType' | 'status' | 'config' | 'connectedAt'
>
type Result = { ok: true } | { ok: false; reason: 'invalid' | 'inactive' | 'limited' }
const invalid: Result = { ok: false, reason: 'invalid' }

function validFields(provider: string, input: FieldSyncInput): boolean {
  const sources = customerFields(provider)
  const known = new Set<string>(),
    destinations = new Set<string>()
  for (const f of input.fields) {
    const source = sources.find((s) => s.external === f.external && s.target === f.target)
    if (!source || known.has(f.external)) return false
    known.add(f.external)
    if (!f.enabled) continue
    // Never change units or silently convert a free text value to a company column.
    if (
      f.target === 'company' &&
      isCompanyColumn(f.attributeKey) &&
      f.attributeKey !== source.attributeKey
    )
      return false
    const destination = f.target + '.' + f.attributeKey
    if (destinations.has(destination)) return false
    destinations.add(destination)
  }
  return true
}

async function ensureDefinitions(tx: SyncTransaction, provider: string, input: FieldSyncInput) {
  const users = await tx.select().from(userAttributeDefinitions)
  const accounts = await tx.select().from(companyAttributeDefinitions)
  const create = []
  for (const f of input.fields.filter((f) => f.enabled)) {
    if (f.target === 'company' && isCompanyColumn(f.attributeKey)) continue
    if ((f.target === 'company' ? accounts : users).some((d) => d.key === f.attributeKey)) continue
    // A new definition is opt-in and namespaced. A deleted custom target
    // cannot be resurrected by stale form data under a different type.
    const preset = customerFields(provider).find((s) => s.external === f.external)
    if (!preset || preset.attributeKey !== f.attributeKey) return false
    create.push(f)
  }
  for (const f of create) {
    const fn = f.target === 'user' ? createUserAttribute : createCompanyAttribute
    await fn(
      {
        key: f.attributeKey,
        label: f.attributeKey,
        externalKey: provider + '.' + f.external,
        type: 'string',
      },
      tx
    )
  }
  return true
}

async function writeSettings(tx: SyncTransaction, id: IntegrationId, settings: FieldSync) {
  await tx
    .update(integrations)
    .set({
      config: sql`jsonb_set(${integrations.config},'{fieldSync}',${JSON.stringify(settings)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(integrations.id, id))
}

async function queuePage(tx: SyncTransaction, row: Installation, runId: string, cursor?: string) {
  const identity = {
    installation: installationIdentity(row),
    kind: 'customer-fields',
    sourceType: 'integration',
    sourceId: row.id,
    destination: {},
    revision: syncHash({ runId, cursor }),
  }
  await queueSyncOperation(
    {
      operationKey: syncOperationKey(identity),
      integrationId: row.id,
      provider: row.integrationType,
      installation: identity.installation,
      kind: identity.kind,
      sourceType: identity.sourceType,
      sourceId: identity.sourceId,
      destination: identity.destination,
      direction: 'inbound',
      payload: { executor: 'customer-fields', data: { runId, cursor } },
    },
    tx
  )
}

function enabled(provider: string, settings: FieldSync | undefined): settings is FieldSync {
  return !!settings && settings.fields.some((f) => f.enabled) && validFields(provider, settings)
}

/** Called in the connection transaction. No enabled fields means no network
 * activity. An installation change invalidates all outstanding page tokens. */
export async function startCustomerFields(tx: SyncTransaction, row: Installation) {
  const parsed = storedCustomerFields.safeParse(row.config.fieldSync)
  if (row.status !== 'active' || !enabled(row.integrationType, parsed.data)) return
  const runId = randomUUID()
  await writeSettings(tx, row.id, {
    ...parsed.data,
    runId,
    lastStartedAt: new Date().toISOString(),
  })
  await queuePage(tx, row, runId)
}

async function locked(tx: SyncTransaction, id: IntegrationId) {
  const [row] = await tx.select().from(integrations).where(eq(integrations.id, id)).for('update')
  return row && getIntegration(row.integrationType)?.readCustomerPage ? row : null
}

/** Config and definitions become visible in one transaction. On first
 * opt-in the first import is queued immediately. */
export async function configureCustomerFields(
  id: IntegrationId,
  input: FieldSyncInput
): Promise<Result> {
  const parsed = customerFieldInput.safeParse(input)
  if (!parsed.success) return invalid
  return db.transaction(async (tx) => {
    const row = await locked(tx, id)
    if (!row || row.status !== 'active') return { ok: false, reason: 'inactive' } as const
    const provider = row.integrationType
    if (
      !validFields(provider, parsed.data) ||
      !(await ensureDefinitions(tx, provider, parsed.data))
    )
      return invalid
    const previous = storedCustomerFields.safeParse(row.config.fieldSync).data
    if (previous && syncHash(customerFieldInput.parse(previous)) === syncHash(parsed.data))
      return { ok: true } as const
    const settings = {
      ...parsed.data,
      lastSyncedAt: previous?.lastSyncedAt,
      lastStartedAt: previous?.lastStartedAt,
    }
    if (enabled(provider, settings) && !tooSoon(previous)) {
      await startCustomerFields(tx, { ...row, config: { fieldSync: settings } })
    } else {
      // No run id on the new settings. An old page already in flight cannot land.
      await writeSettings(tx, id, settings)
    }
    return { ok: true } as const
  })
}

function tooSoon(settings?: FieldSync) {
  return (
    !!settings?.lastStartedAt && Date.now() - Date.parse(settings.lastStartedAt) < MANUAL_INTERVAL
  )
}

export async function queueCustomerFields(id: IntegrationId, scheduled = false): Promise<Result> {
  return db.transaction(async (tx) => {
    const row = await locked(tx, id)
    if (!row || row.status !== 'active') return { ok: false, reason: 'inactive' } as const
    const settings = storedCustomerFields.safeParse(row.config.fieldSync).data
    if (!enabled(row.integrationType, settings)) return invalid
    if (tooSoon(settings) || (scheduled && (customerFieldsDueAt(row) ?? Infinity) > Date.now()))
      return { ok: false, reason: 'limited' } as const
    await startCustomerFields(tx, row)
    return { ok: true } as const
  })
}

export function customerFieldsDueAt(
  row: Pick<Installation, 'status' | 'config' | 'integrationType'>
): number | null {
  const settings = storedCustomerFields.safeParse(row.config.fieldSync).data
  if (row.status !== 'active' || !enabled(row.integrationType, settings)) return null
  return settings.lastStartedAt
    ? Date.parse(settings.lastStartedAt) + (settings.runId ? DAILY_INTERVAL : MANUAL_INTERVAL)
    : 0
}

/** Only a page token goes in the encrypted payload. Reads happen outside
 * the transaction, values never enter the ledger or logs. */
export async function prepareCustomerPage(
  op: SyncOperation,
  row: Installation,
  data: Record<string, unknown>
) {
  const { runId, cursor } = data
  const read = getIntegration(row.integrationType)?.readCustomerPage
  const settings = storedCustomerFields.safeParse(row.config.fieldSync).data
  if (
    !read ||
    typeof runId !== 'string' ||
    !enabled(row.integrationType, settings) ||
    settings.runId !== runId
  )
    return null
  const page = await withIntegrationReadAuth(row.id, async (auth) => {
    if (auth.installation !== op.installation || !auth.accessToken)
      throw Object.assign(new Error('Reconnect to import customer fields'), { status: 401 })
    return read({
      accessToken: auth.accessToken,
      config: auth.config,
      cursor: typeof cursor === 'string' ? cursor : undefined,
    })
  })
  if (page.next && page.next === cursor) throw new Error('Customer cursor did not advance')
  return async (tx: SyncTransaction): Promise<SyncOutcome> => {
    const current = await locked(tx, row.id)
    const saved = storedCustomerFields.safeParse(current?.config.fieldSync).data
    if (
      !current ||
      current.status !== 'active' ||
      installationIdentity(current) !== op.installation ||
      saved?.runId !== runId
    )
      return { state: 'superseded' }
    const counts = await mergeCustomerPage(tx, row.integrationType, settings, page.records)
    if (page.next) await queuePage(tx, row, runId, page.next)
    else await writeSettings(tx, row.id, { ...saved, lastSyncedAt: new Date().toISOString() })
    log.info(
      { provider: row.integrationType, ...counts, more: !!page.next },
      'customer page processed'
    )
    return { state: 'succeeded', result: counts }
  }
}
