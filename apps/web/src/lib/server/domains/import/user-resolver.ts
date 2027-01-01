/**
 * User resolution for CSV import.
 *
 * Resolves CSV authors to principal IDs, creating new user+principal
 * records when needed. Email is the identity when present; a name with
 * no email creates a name-only portal contact (same shape as
 * createPortalUser). Rows with neither are rejected — the importer is
 * never used as the author.
 *
 * Adapted from scripts/import/core/user-resolver.ts for
 * use within the in-app CSV import flow.
 */

import { db, eq, and, inArray, isNull, sql, asc, user, principal } from '@/lib/server/db'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createPrincipals } from '@/lib/server/domains/principals/principal.factory'
import { accountDisplayName } from '@/lib/shared/greeting-name'

interface PendingUser {
  principalId: PrincipalId
  userId: UserId
  email: string | null
  name: string
  emailVerified: boolean
}

function nameCacheKey(name: string): string {
  return `name:${name.toLowerCase()}`
}

/**
 * Resolves CSV authors to principal IDs.
 *
 * - Caches lookups per instance (create once per import job)
 * - Batches user+principal creation via flushPendingCreates()
 * - Case-insensitive email matching; case-insensitive name matching for
 *   name-only contacts (never matches an identified user by display name)
 */
export class ImportUserResolver {
  // null records a lookup miss until the first CSV row queues the create.
  private cache = new Map<string, PrincipalId | null>()
  private pendingCreates: PendingUser[] = []

  /**
   * Look up one batch without creating people. Resolve in CSV order afterwards:
   * the first occurrence still owns the name, verification flag and preview badge.
   * A post can have many voters, so cap each lookup independently of the row limit.
   */
  async preload(people: Iterable<{ email?: string | null; name?: string | null }>): Promise<void> {
    const emails = new Set<string>()
    const names = new Set<string>()
    for (const person of people) {
      const email = person.email?.trim().toLowerCase()
      if (email) {
        if (!this.cache.has(email)) emails.add(email)
      } else {
        const name = person.name?.trim().toLowerCase()
        if (name && !this.cache.has(nameCacheKey(name))) names.add(name)
      }
    }

    const batchSize = 500
    const byEmail = [...emails]
    for (let start = 0; start < byEmail.length; start += batchSize) {
      const batch = byEmail.slice(start, start + batchSize)
      const rows = await db
        .select({ email: user.email, principalId: principal.id })
        .from(user)
        .innerJoin(principal, eq(principal.userId, user.id))
        .where(inArray(user.email, batch))
      for (const email of batch) this.cache.set(email, null)
      for (const row of rows) if (row.email) this.cache.set(row.email, row.principalId)
    }

    // A name-only contact must never select an identified person. Keep the
    // earliest matching principal if several contacts share the same name.
    const byName = [...names]
    const lowered = sql<string>`lower(${principal.displayName})`
    for (let start = 0; start < byName.length; start += batchSize) {
      const batch = byName.slice(start, start + batchSize)
      const rows = await db
        .selectDistinctOn([lowered], { name: lowered, principalId: principal.id })
        .from(user)
        .innerJoin(principal, eq(principal.userId, user.id))
        .where(and(isNull(user.email), inArray(lowered, batch)))
        .orderBy(lowered, asc(principal.createdAt))
      for (const name of batch) this.cache.set(nameCacheKey(name), null)
      for (const row of rows) this.cache.set(nameCacheKey(row.name), row.principalId)
    }
  }

  /**
   * Resolve a CSV author to a principal ID.
   *
   * Email present: existing user+principal by email, else queue a new
   * claimable shell (`emailVerified` applies only to that create).
   * Email empty, name present: existing name-only contact by display
   * name, else queue a name-only portal person.
   * Both empty: throws — CSV rows without an author are rejected at
   * schema validation; callers that might see an empty identity (voters)
   * must skip before calling this.
   *
   * `emailVerified` applies only when THIS call queues an email create
   * (default true: import shells must be claimable via SSO). Existing
   * users (and already-queued creates) are never flipped. Name-only
   * creates are always unverified — there is no address to vouch for.
   */
  async resolve(
    email: string | null | undefined,
    name: string | null | undefined,
    emailVerified = true
  ): Promise<PrincipalId> {
    const normalizedEmail = email?.trim().toLowerCase() ?? ''
    const trimmedName = name?.trim() ?? ''
    if (!normalizedEmail && !trimmedName) throw new Error('Import author requires a name or email')
    const key = normalizedEmail || nameCacheKey(trimmedName)
    if (!this.cache.has(key)) await this.preload([{ email, name }])
    const existing = this.cache.get(key)
    if (existing) return existing

    const principalId = createId('principal')
    this.pendingCreates.push({
      principalId,
      userId: createId('user'),
      email: normalizedEmail || null,
      name: trimmedName || normalizedEmail.split('@')[0],
      emailVerified: normalizedEmail ? emailVerified : false,
    })
    this.cache.set(key, principalId)
    return principalId
  }

  /**
   * Flush all pending user+member creations to the database.
   * Call this once per batch after all resolves are done.
   */
  async flushPendingCreates(): Promise<number> {
    if (this.pendingCreates.length === 0) return 0

    const toCreate = [...this.pendingCreates]
    this.pendingCreates = []

    const chunkSize = 100
    for (let i = 0; i < toCreate.length; i += chunkSize) {
      const chunk = toCreate.slice(i, i + chunkSize)

      // Create user records
      await db.insert(user).values(
        chunk.map((u) => ({
          id: u.userId,
          email: u.email,
          name: u.name,
          emailVerified: u.emailVerified,
          createdAt: new Date(),
          updatedAt: new Date(),
        }))
      )

      // Create principal records (single multi-row insert, no N+1)
      await createPrincipals(
        chunk.map((u) => ({
          id: u.principalId,
          userId: u.userId,
          role: 'user' as const,
          // A person without an email is found again by this exact name.
          displayName: u.email ? accountDisplayName(u.name, u.email) : u.name,
        }))
      )
    }

    return toCreate.length
  }

  get pendingCount(): number {
    return this.pendingCreates.length
  }
}
