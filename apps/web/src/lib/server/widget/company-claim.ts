/**
 * The optional `company` claim of a widget ssoToken:
 * `{ id, name, plan?, attributes? }`, where `id` is the host app's own id for
 * the company and is stored as its external ID.
 */
import { z } from 'zod'
import type { PrincipalId } from '@quackback/ids'
import { db, eq, principal } from '@/lib/server/db'
import { coerceAttributeValue } from '@/lib/shared/coerce-attribute-value'
import { reevaluateSegmentsForPerson } from '@/lib/server/domains/segments/segment-person-change'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'widget-company-claim' })

// Same limits as the admin company form.
const companyClaimSchema = z.object({
  id: z.string().trim().min(1).max(255),
  name: z.string().trim().min(1).max(200),
  plan: z.string().trim().max(100).nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
})

type CompanyClaim = z.infer<typeof companyClaimSchema>

/**
 * An object under `company` is the company claim. A text value stays an
 * ordinary person attribute, as tokens that already send one expect.
 */
export function isCompanyClaim(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Keep the attributes that have a company attribute definition and fit its type. */
async function coerceCompanyAttributes(claimed: NonNullable<CompanyClaim['attributes']>) {
  const attributes: Record<string, unknown> = {}
  const attributeRemovals: string[] = []
  if (Object.keys(claimed).length === 0) return { attributes, attributeRemovals }

  const { listCompanyAttributes } = await import('@/lib/server/domains/company-attributes')
  const definitions = new Map((await listCompanyAttributes()).map((d) => [d.key, d.type]))
  for (const [key, value] of Object.entries(claimed)) {
    const type = definitions.get(key)
    if (!type) continue
    if (value === null) {
      attributeRemovals.push(key)
      continue
    }
    const coerced = coerceAttributeValue(value, type)
    if (coerced !== undefined) attributes[key] = coerced
  }
  return { attributes, attributeRemovals }
}

/**
 * Create or update the claimed company and link the person to it. Never fails
 * the identify it is part of: a bad claim or a failed write is logged.
 */
export async function applyCompanyClaim(principalId: PrincipalId, value: unknown): Promise<void> {
  if (!isCompanyClaim(value)) return
  const parsed = companyClaimSchema.safeParse(value)
  if (!parsed.success) {
    log.warn(
      { principal_id: principalId, fields: parsed.error.issues.map((i) => i.path.join('.')) },
      'ignored an invalid company claim'
    )
    return
  }

  try {
    // Loaded only for tokens that carry a company.
    const { attachPrincipal, upsertCompanyByExternalId } =
      await import('@/lib/server/domains/companies')
    const { id, name, plan, attributes = {} } = parsed.data
    const { company, changed } = await upsertCompanyByExternalId({
      externalId: id,
      name,
      plan,
      ...(await coerceCompanyAttributes(attributes)),
    })
    const current = await db.query.principal.findFirst({
      where: eq(principal.id, principalId),
      columns: { companyId: true },
    })
    if (current?.companyId !== company.id) {
      await attachPrincipal(company.id, principalId)
    } else if (changed) {
      await reevaluateSegmentsForPerson({ principalId }, ['company'], 'widget_identify')
    }
  } catch (err) {
    log.error({ err, principal_id: principalId }, 'failed to apply the company claim')
  }
}
