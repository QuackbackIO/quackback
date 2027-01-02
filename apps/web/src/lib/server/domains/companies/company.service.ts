/* oxlint-disable max-lines -- companyFilterConditions composes the external-id,
   segment, and tag restriction joins alongside the existing CRUD */
/**
 * Companies service (support platform §4.4): CRUD plus the person-to-company
 * links that give agents plan / MRR context in the inbox.
 *
 * `domain` is unique case-insensitively (enforced by the LOWER functional index
 * in migration 0140); `external_id` is unique when present. The DB indexes are
 * the source of truth, so a duplicate surfaces as a ConflictError from the
 * unique-violation handler rather than a racy pre-check.
 */
import {
  db,
  eq,
  and,
  asc,
  inArray,
  sql,
  companies,
  principal,
  user,
  userSegments,
  userTagAssignments,
  conversations,
  tickets,
} from '@/lib/server/db'
import { toUuid, type PrincipalId, type SegmentId, type UserTagId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { conversationFilter } from '@/lib/server/policy/conversations'
import { ticketFilter } from '@/lib/server/policy/tickets'
import { emitBestEffort } from '@/lib/server/events/emit'
import { companyCreated, companyDeleted } from '@/lib/server/events/catalogue'
import { NotFoundError, ValidationError, ConflictError } from '@/lib/shared/errors'
import { isUniqueViolation } from '@/lib/server/utils'
import { realEmail } from '@/lib/shared/anonymous-email'
import { resolveUserAvatarUrl } from '@/lib/server/domains/principals/principal-display'
import { logger } from '@/lib/server/logger'
import {
  reevaluateSegmentsForEveryone,
  reevaluateSegmentsForPerson,
} from '@/lib/server/domains/segments/segment-person-change'
import { notTestConversation, notTestTicket, notTestPrincipal } from '@/lib/server/test-data'
import type {
  Company,
  CompanyId,
  CompanyWithMemberCount,
  CompanyListFilter,
  CompanyListPage,
  CompanyAttrFilter,
  CompanyMember,
  CompanyActivityCounts,
  CreateCompanyInput,
  UpdateCompanyInput,
  QualifyCompanyInput,
  UpsertCompanyByExternalIdInput,
} from './company.types'

const log = logger.child({ component: 'companies' })

/** Trim to a value or null (empty strings become null so partial indexes skip them). */
function nullableTrim(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** Map a Postgres unique violation on companies onto a typed ConflictError. */
function translateUniqueError(err: unknown): never {
  if (isUniqueViolation(err)) {
    // Drizzle wraps the driver error; the pg fields live on `cause`.
    const pgErr = (err as { cause?: unknown }).cause ?? err
    const e = pgErr as { constraint?: string; constraint_name?: string; detail?: string }
    // The driver may expose the violated index as `constraint`, `constraint_name`,
    // or only in the `detail` text ("Key (external_id)=... already exists").
    const marker = `${e.constraint ?? ''} ${e.constraint_name ?? ''} ${e.detail ?? ''}`
    if (marker.includes('external_id')) {
      throw new ConflictError('COMPANY_EXTERNAL_ID_EXISTS', 'That external ID is already in use')
    }
    throw new ConflictError('COMPANY_DOMAIN_EXISTS', 'A company with that domain already exists')
  }
  throw err
}

export async function createCompany(input: CreateCompanyInput): Promise<Company> {
  const name = input.name?.trim()
  if (!name) {
    throw new ValidationError('VALIDATION_ERROR', 'Company name is required')
  }
  log.info({ name }, 'create company')
  try {
    const [row] = await db
      .insert(companies)
      .values({
        name,
        domain: nullableTrim(input.domain),
        externalId: nullableTrim(input.externalId),
        plan: nullableTrim(input.plan),
        mrrCents: input.mrrCents ?? null,
        size: nullableTrim(input.size),
        website: nullableTrim(input.website),
        industry: nullableTrim(input.industry),
        source: input.source ?? 'api',
        customAttributes: input.customAttributes ?? {},
      })
      .returning()
    // WO-6c: audit-relevant company creation event.
    void emitBestEffort(companyCreated, {
      payload: { companyId: row.id, name: row.name },
      actor: { type: 'service' },
      entityId: row.id,
      context: { source: 'admin' },
    })
    return row
  } catch (err) {
    translateUniqueError(err)
  }
}

export async function updateCompany(
  id: CompanyId,
  input: UpdateCompanyInput,
  executor: typeof db | import('@/lib/server/db').Transaction = db
): Promise<Company> {
  const updateData: Partial<typeof companies.$inferInsert> = {}
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new ValidationError('VALIDATION_ERROR', 'Company name cannot be empty')
    updateData.name = name
  }
  if (input.domain !== undefined) updateData.domain = nullableTrim(input.domain)
  if (input.externalId !== undefined) updateData.externalId = nullableTrim(input.externalId)
  if (input.source === 'api') updateData.source = 'api'
  if (input.plan !== undefined) updateData.plan = nullableTrim(input.plan)
  if (input.mrrCents !== undefined) updateData.mrrCents = input.mrrCents
  if (input.size !== undefined) updateData.size = nullableTrim(input.size)
  if (input.website !== undefined) updateData.website = nullableTrim(input.website)
  if (input.industry !== undefined) updateData.industry = nullableTrim(input.industry)
  if (input.customAttributes !== undefined) updateData.customAttributes = input.customAttributes

  if (Object.keys(updateData).length === 0) {
    return getCompany(id)
  }

  log.info({ company_id: id }, 'update company')
  try {
    const [row] = await executor
      .update(companies)
      .set(updateData)
      .where(eq(companies.id, id))
      .returning()
    if (!row) {
      throw new NotFoundError('COMPANY_NOT_FOUND', `Company with ID ${id} not found`)
    }
    return row
  } catch (err) {
    if (err instanceof NotFoundError) throw err
    translateUniqueError(err)
  }
}

/**
 * Create the company with this external ID, or bring it up to date. `changed`
 * is false when the stored record already says all of it, so a caller on a hot
 * path writes nothing.
 */
export async function upsertCompanyByExternalId(
  input: UpsertCompanyByExternalIdInput
): Promise<{ company: Company; changed: boolean }> {
  const { externalId, name, plan, attributes = {}, attributeRemovals = [] } = input
  const findExisting = () =>
    db.query.companies.findFirst({ where: eq(companies.externalId, externalId) })

  let existing = await findExisting()
  if (!existing) {
    try {
      const company = await createCompany({
        externalId,
        name,
        plan,
        customAttributes: attributes,
      })
      return { company, changed: true }
    } catch (err) {
      // Someone else created it between the lookup and the insert.
      existing = await findExisting()
      if (!existing) throw err
    }
  }

  const updates: Record<string, unknown> = {}
  if (name !== existing.name) updates.name = name
  if (plan !== undefined && nullableTrim(plan) !== existing.plan) updates.plan = nullableTrim(plan)
  const stored = existing.customAttributes
  const attributesChanged =
    Object.entries(attributes).some(([key, value]) => stored[key] !== value) ||
    attributeRemovals.some((key) => key in stored)
  if (attributesChanged) {
    // Merged in SQL so a concurrent writer's other keys are not overwritten.
    let merged = sql`(${companies.customAttributes} || ${JSON.stringify(attributes)}::jsonb)`
    for (const key of attributeRemovals) merged = sql`(${merged} - ${key}::text)`
    updates.customAttributes = merged
  }
  if (Object.keys(updates).length === 0) return { company: existing, changed: false }

  log.info({ company_id: existing.id }, 'update company by external id')
  const [row] = await db
    .update(companies)
    .set(updates)
    .where(eq(companies.id, existing.id))
    .returning()
  if (!row) {
    throw new NotFoundError('COMPANY_NOT_FOUND', `Company with ID ${existing.id} not found`)
  }
  return { company: row, changed: true }
}

export async function deleteCompany(id: CompanyId): Promise<void> {
  log.info({ company_id: id }, 'delete company')
  // FK is ON DELETE SET NULL, so people are detached rather than orphaned.
  const [member] = await db
    .select({ id: principal.id })
    .from(principal)
    .where(eq(principal.companyId, id))
    .limit(1)
  const rows = await db
    .delete(companies)
    .where(eq(companies.id, id))
    .returning({ id: companies.id })
  if (rows.length === 0) {
    throw new NotFoundError('COMPANY_NOT_FOUND', `Company with ID ${id} not found`)
  }
  // Every member lost their company link, which company rules read. A
  // company nobody belonged to changes nobody.
  if (member) await reevaluateSegmentsForEveryone(['company'], 'company_delete')
  // WO-6c: audit-relevant company deletion event.
  void emitBestEffort(companyDeleted, {
    payload: { companyId: id },
    actor: { type: 'service' },
    entityId: id,
    context: { source: 'admin' },
  })
}

export async function getCompany(id: CompanyId): Promise<Company> {
  const row = await db.query.companies.findFirst({ where: eq(companies.id, id) })
  if (!row) {
    throw new NotFoundError('COMPANY_NOT_FOUND', `Company with ID ${id} not found`)
  }
  return row
}

/**
 * One company with its linked-people count — the single-record counterpart of
 * the directory list's memberCount projection.
 */
export async function getCompanyWithMemberCount(id: CompanyId): Promise<CompanyWithMemberCount> {
  const rows = await db
    .select({
      company: companies,
      memberCount: sql<number>`count(${principal.id})::int`.as('member_count'),
    })
    .from(companies)
    .leftJoin(principal, and(eq(principal.companyId, companies.id), notTestPrincipal(principal.id)))
    .where(eq(companies.id, id))
    .groupBy(companies.id)
  const row = rows[0]
  if (!row) {
    throw new NotFoundError('COMPANY_NOT_FOUND', `Company with ID ${id} not found`)
  }
  return { ...row.company, memberCount: row.memberCount }
}

/** One jsonb predicate over companies.custom_attributes — same operator set as
 *  the People directory's metadata filters so the two tabs behave alike. */
function attrConditionSql(attr: CompanyAttrFilter): ReturnType<typeof sql> | null {
  const jsonVal = sql`(${companies.customAttributes}::jsonb->>${attr.key})`
  switch (attr.op) {
    case 'eq':
      return sql`${jsonVal} = ${attr.value}`
    case 'neq':
      return sql`${jsonVal} != ${attr.value}`
    case 'contains':
      return sql`${jsonVal} ILIKE ${'%' + attr.value + '%'}`
    case 'starts_with':
      return sql`${jsonVal} ILIKE ${attr.value + '%'}`
    case 'ends_with':
      return sql`${jsonVal} ILIKE ${'%' + attr.value}`
    case 'gt':
      return sql`(${jsonVal})::numeric > ${Number(attr.value)}`
    case 'gte':
      return sql`(${jsonVal})::numeric >= ${Number(attr.value)}`
    case 'lt':
      return sql`(${jsonVal})::numeric < ${Number(attr.value)}`
    case 'lte':
      return sql`(${jsonVal})::numeric <= ${Number(attr.value)}`
    case 'is_set':
      return sql`${jsonVal} IS NOT NULL`
    case 'is_not_set':
      return sql`${jsonVal} IS NULL`
    default:
      return null
  }
}

const MRR_OPERATOR_SQL = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const

/** Standard columns the directory may filter with string operators. */
const FILTERABLE_COLUMNS = {
  source: () => companies.source,
  size: () => companies.size,
  website: () => companies.website,
  industry: () => companies.industry,
} as const

/** One string predicate over a whitelisted standard column. */
function columnConditionSql(field: CompanyAttrFilter): ReturnType<typeof sql> | null {
  const column = FILTERABLE_COLUMNS[field.key as keyof typeof FILTERABLE_COLUMNS]?.()
  if (!column) return null
  switch (field.op) {
    case 'eq':
      return sql`LOWER(${column}) = LOWER(${field.value})`
    case 'neq':
      return sql`(${column} IS NULL OR LOWER(${column}) != LOWER(${field.value}))`
    case 'contains':
      return sql`${column} ILIKE ${'%' + field.value + '%'}`
    case 'is_set':
      return sql`${column} IS NOT NULL`
    case 'is_not_set':
      return sql`${column} IS NULL`
    default:
      return null
  }
}

/** Default keyset page size for the companies directory list. */
export const DEFAULT_COMPANY_PAGE_SIZE = 50

/** Translate the directory filters into WHERE predicates (shared by the list
 *  and count paths so both scope to exactly the same set). */
function companyFilterConditions(filter: CompanyListFilter): ReturnType<typeof sql>[] {
  const conditions: ReturnType<typeof sql>[] = []

  const search = filter.search?.trim()
  if (search) {
    const pattern = `%${search}%`
    conditions.push(
      sql`(${companies.name} ILIKE ${pattern} OR ${companies.domain} ILIKE ${pattern})`
    )
  }
  if (filter.plan?.trim()) {
    conditions.push(sql`LOWER(${companies.plan}) = LOWER(${filter.plan.trim()})`)
  }
  if (filter.mrr) {
    const op = MRR_OPERATOR_SQL[filter.mrr.op]
    // The filter speaks whole currency units (what agents see in the list);
    // the column stores minor units.
    conditions.push(sql`(${companies.mrrCents} / 100.0) ${sql.raw(op)} ${Number(filter.mrr.value)}`)
  }
  for (const field of filter.fields ?? []) {
    const cond = columnConditionSql(field)
    if (cond) conditions.push(cond)
  }
  for (const attr of filter.attrs ?? []) {
    const cond = attrConditionSql(attr)
    if (cond) conditions.push(cond)
  }

  if (filter.externalId?.trim()) {
    // Exact match; unknown external references match nothing rather than erroring.
    conditions.push(sql`${companies.externalId} = ${filter.externalId.trim()}`)
  }
  if (filter.segmentId) {
    // Members' segments: user_segments is the engine's membership set for both
    // manual and dynamic segments (dynamic rows are the evaluation cache).
    conditions.push(
      inArray(
        companies.id,
        db
          .select({ companyId: principal.companyId })
          .from(principal)
          .innerJoin(userSegments, eq(userSegments.principalId, principal.id))
          .where(eq(userSegments.segmentId, filter.segmentId as SegmentId))
      )
    )
  }
  if (filter.tagId) {
    // Members carry principal tags, so a tagged person surfaces their company.
    conditions.push(
      inArray(
        companies.id,
        db
          .select({ companyId: principal.companyId })
          .from(principal)
          .innerJoin(userTagAssignments, eq(userTagAssignments.principalId, principal.id))
          .where(eq(userTagAssignments.tagId, filter.tagId as UserTagId))
      )
    )
  }

  return conditions
}

/**
 * List companies with their linked-people counts, ordered by name. Unpaginated:
 * returns the full matching set. Used by the CSV exporters and the inbox company
 * picker, which need every row. The interactive directory list uses the keyset-
 * paginated {@link listCompaniesPage} instead.
 */
export async function listCompanies(
  filter: CompanyListFilter = {}
): Promise<CompanyWithMemberCount[]> {
  const conditions = companyFilterConditions(filter)
  const rows = await db
    .select({
      company: companies,
      memberCount: sql<number>`count(${principal.id})::int`.as('member_count'),
    })
    .from(companies)
    .leftJoin(principal, and(eq(principal.companyId, companies.id), notTestPrincipal(principal.id)))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(companies.id)
    .orderBy(companies.name, companies.id)
  return rows.map((r) => ({ ...r.company, memberCount: r.memberCount }))
}

/**
 * Keyset-paginated companies list for the interactive directory: `limit` rows
 * per page (default DEFAULT_COMPANY_PAGE_SIZE), with an opaque `cursor` (the
 * previous page's last company id) re-resolved from the DB so the (name, id)
 * ordering + ties page deterministically.
 */
export async function listCompaniesPage(filter: CompanyListFilter = {}): Promise<CompanyListPage> {
  const limit = Math.min(filter.limit ?? DEFAULT_COMPANY_PAGE_SIZE, 200)
  const conditions = companyFilterConditions(filter)

  if (filter.cursor) {
    const [cursorRow] = await db
      .select({ name: companies.name, id: companies.id })
      .from(companies)
      .where(eq(companies.id, filter.cursor as CompanyId))
      .limit(1)
    if (cursorRow) {
      // (name ASC, id ASC): the next page is rows whose name sorts after the
      // cursor's, or the same name with a larger id. The id column is a uuid, so
      // the branded TypeID cursor must be cast before the raw comparison.
      const cursorUuid = toUuid(cursorRow.id)
      conditions.push(
        sql`(${companies.name} > ${cursorRow.name} OR (${companies.name} = ${cursorRow.name} AND ${companies.id} > ${cursorUuid}))`
      )
    }
  }

  const rows = await db
    .select({
      company: companies,
      memberCount: sql<number>`count(${principal.id})::int`.as('member_count'),
    })
    .from(companies)
    .leftJoin(principal, and(eq(principal.companyId, companies.id), notTestPrincipal(principal.id)))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(companies.id)
    .orderBy(companies.name, companies.id)
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const items = page.map((r) => ({ ...r.company, memberCount: r.memberCount }))
  return {
    items,
    hasMore,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
  }
}

/** Cheap total-company count for the directory nav badge (no member-count join
 *  or pagination). Honors the same filters as listCompanies. */
export async function countCompanies(filter: CompanyListFilter = {}): Promise<number> {
  const conditions = companyFilterConditions(filter)
  const [row] = await db
    .select({ count: sql<number>`count(*)::int`.as('count') })
    .from(companies)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
  return row?.count ?? 0
}

/** The people attached to a company, oldest first (directory profile roster). */
export async function listMembers(companyId: CompanyId): Promise<CompanyMember[]> {
  const rows = await db
    .select({
      principalId: principal.id,
      displayName: principal.displayName,
      email: user.email,
      userImage: user.image,
      userImageKey: user.imageKey,
      principalAvatarUrl: principal.avatarUrl,
      type: principal.type,
      createdAt: principal.createdAt,
    })
    .from(principal)
    .leftJoin(user, eq(user.id, principal.userId))
    .where(and(eq(principal.companyId, companyId), notTestPrincipal(principal.id)))
    .orderBy(asc(principal.createdAt))
  return rows.map((r) => ({
    principalId: r.principalId,
    displayName: r.displayName,
    email: realEmail(r.email),
    avatarUrl: resolveUserAvatarUrl({
      userImage: r.userImage,
      userImageKey: r.userImageKey,
      principalAvatarUrl: r.principalAvatarUrl,
    }),
    type: r.type,
    createdAt: r.createdAt,
  }))
}

/** Activity rollup counts: member conversations + tickets linked to the company. */
export async function getActivityCounts(
  companyId: CompanyId,
  actor: Actor
): Promise<CompanyActivityCounts> {
  const [conv] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(conversations)
    .innerJoin(principal, eq(principal.id, conversations.visitorPrincipalId))
    .where(
      and(
        eq(principal.companyId, companyId),
        conversationFilter(actor),
        notTestConversation(conversations.id)
      )
    )
  const [tick] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.companyId, companyId), ticketFilter(actor), notTestTicket(tickets.id)))
  return { conversations: conv?.count ?? 0, tickets: tick?.count ?? 0 }
}

/** The company a person belongs to, or null. */
export async function getForPrincipal(principalId: PrincipalId): Promise<Company | null> {
  const [row] = await db
    .select({ company: companies })
    .from(principal)
    .innerJoin(companies, eq(companies.id, principal.companyId))
    .where(eq(principal.id, principalId))
    .limit(1)
  return row?.company ?? null
}

/**
 * Inbox-sidebar qualification (§K2): committing a company name for a contact
 * creates-or-attaches by case-insensitive name match. A new record is born
 * with `source: 'manual'`; a matched record keeps its source, and any
 * qualification fields the agent provided are written through (company
 * attribute edits are global — every attached person sees them).
 */
export async function qualifyCompany(input: QualifyCompanyInput): Promise<Company> {
  const name = input.name?.trim()
  if (!name) {
    throw new ValidationError('VALIDATION_ERROR', 'Company name is required')
  }

  // A stale person ID must not create a company or change a shared one.
  const principalId = input.principalId as PrincipalId
  const person = await db.query.principal.findFirst({
    columns: { id: true },
    where: eq(principal.id, principalId),
  })
  if (!person) throw new NotFoundError('PRINCIPAL_NOT_FOUND', 'Person not found.')

  const [match] = await db
    .select()
    .from(companies)
    .where(sql`LOWER(${companies.name}) = LOWER(${name})`)
    .orderBy(asc(companies.createdAt))
    .limit(1)

  let company: Company
  if (match) {
    const updates: UpdateCompanyInput = {}
    if (nullableTrim(input.size)) updates.size = input.size
    if (nullableTrim(input.website)) updates.website = input.website
    if (nullableTrim(input.industry)) updates.industry = input.industry
    company =
      Object.keys(updates).length > 0 ? await updateCompany(match.id as CompanyId, updates) : match
  } else {
    company = await createCompany({
      name,
      size: input.size,
      website: input.website,
      industry: input.industry,
      source: 'manual',
    })
  }

  await attachPrincipal(company.id as CompanyId, principalId)
  return company
}

/** Link a person to a company (verifying the company exists first). */
export async function attachPrincipal(
  companyId: CompanyId,
  principalId: PrincipalId
): Promise<void> {
  await getCompany(companyId)
  log.info({ company_id: companyId, principal_id: principalId }, 'attach principal to company')
  const [row] = await db
    .update(principal)
    .set({ companyId })
    .where(eq(principal.id, principalId))
    .returning({ id: principal.id })
  if (!row) {
    throw new NotFoundError('PRINCIPAL_NOT_FOUND', 'Person not found.')
  }
  await reevaluateSegmentsForPerson({ principalId }, ['company'], 'company_link')
}

/** Unlink a person from their company. */
export async function detachPrincipal(principalId: PrincipalId): Promise<void> {
  log.info({ principal_id: principalId }, 'detach principal from company')
  await db.update(principal).set({ companyId: null }).where(eq(principal.id, principalId))
  await reevaluateSegmentsForPerson({ principalId }, ['company'], 'company_link')
}
