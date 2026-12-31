/**
 * Portal user identify (upsert) and update operations
 *
 * Provides identifyPortalUser (create-or-update by email) and
 * updatePortalUser (update existing user by principal ID).
 */

import { db, eq, and, principal, user, type Database, type Transaction } from '@/lib/server/db'
import type { PrincipalId, UserId } from '@quackback/ids'
import { generateId } from '@quackback/ids'
import {
  createPrincipal,
  ensurePrincipalForUser,
  updatePrincipalFields,
} from '@/lib/server/domains/principals/principal.factory'
import {
  lockPrincipalForProfile,
  nextDisplayName,
  syncPrincipalFromAccount,
} from '@/lib/server/domains/principals/profile-write-lock'
import { NotFoundError } from '@/lib/shared/errors'
import { accountDisplayName } from '@/lib/shared/greeting-name'
import { isTeamMember } from '@/lib/shared/roles'
import { clearUnprovenAccess } from '@/lib/server/auth/clear-unproven-access'
import { isUniqueViolation } from '@/lib/server/utils'
import { normalizeLocale } from '@/lib/shared/i18n'
import type {
  IdentifyPortalUserInput,
  IdentifyPortalUserResult,
  UpdatePortalUserInput,
  UpdatePortalUserResult,
} from './user.types'
import {
  USER_COLUMNS,
  EXTERNAL_ID_KEY,
  parseUserAttributes,
  extractExternalId,
  validateInputAttributes,
  metadataMergeSql,
} from './user.attributes'
import { personLanguageOf } from './person-language'
import {
  reevaluateSegmentsForNewcomer,
  reevaluateSegmentsForPerson,
} from '@/lib/server/domains/segments/segment-person-change'
import {
  changedMetadataFields,
  type PersonField,
} from '@/lib/server/domains/segments/segment-person-fields'

/** The segment-readable fields an update of a user row changes. */
function changedPersonFields(
  updates: Record<string, unknown>,
  storedMetadata: string | null,
  metadataUpdates: Record<string, unknown>,
  metadataRemovals: string[]
): PersonField[] {
  const fields: PersonField[] = []
  if ('name' in updates) fields.push('name')
  if ('emailVerified' in updates) fields.push('email_verified')
  if ('metadata' in updates) {
    fields.push(...changedMetadataFields(storedMetadata, metadataUpdates, metadataRemovals))
  }
  return fields
}

/**
 * Write an update of an existing user row.
 *
 * An update that turns `emailVerified` from false to true is the caller
 * vouching for the address, and the first proof of it. Whatever signed in to
 * the account before that (password, provider links, sessions) is removed in
 * the same transaction, so nothing that predates the proof still signs in.
 * The flag is read again under a row lock: when another proof verified the
 * address first, that proof's own sign-in is standing and nothing is removed.
 * A teammate keeps their sign-in: their access comes from their place on the
 * team, which an admin gave them, and not from the address.
 * Any other update is a plain write.
 *
 * Resolves the person fields the write changed beyond the columns in
 * `updates`: removing the accounts changes the sign-up source, which rules
 * read, so the caller re-evaluates that too.
 */
export async function writeUserUpdates(
  userId: UserId,
  updates: Record<string, unknown>,
  wasVerified: boolean,
  transaction?: Transaction
): Promise<PersonField[]> {
  const write = (executor: Database | Transaction) =>
    executor.update(user).set(updates).where(eq(user.id, userId))
  if (updates.emailVerified !== true || wasVerified) {
    await write(transaction ?? db)
    return []
  }
  const verify = async (tx: Transaction): Promise<PersonField[]> => {
    let cleared = false
    const [current] = await tx
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .for('update')
    if (current && !current.emailVerified) {
      const [holder] = await tx
        .select({ role: principal.role })
        .from(principal)
        .where(eq(principal.userId, userId))
        .limit(1)
      if (!isTeamMember(holder?.role)) {
        await clearUnprovenAccess(tx, userId, { keepCredential: false })
        cleared = true
      }
    }
    await write(tx)
    return cleared ? ['signup_source'] : []
  }
  return transaction ? verify(transaction) : db.transaction(verify)
}

/**
 * Serialize profile changes with other identifies and promotions. A widget
 * may only edit a portal user. A promotion that won the lock takes precedence.
 */
export async function writeIdentifyUpdates(
  userId: UserId,
  updates: Record<string, unknown>,
  wasVerified: boolean,
  profile: { name?: string; image?: string },
  source: 'widget' | 'api'
) {
  return db.transaction(async (tx) => {
    let person = await lockPrincipalForProfile(tx, userId)
    let created = false
    if (!person) {
      // The account can outlive portal removal. Claim the principal before
      // locking the account, or lock the concurrent creator's row.
      const result = await ensurePrincipalForUser({ userId, role: 'user' }, tx)
      created = result.created
      person = created ? result.principal : await lockPrincipalForProfile(tx, userId)
    }
    if (!person) throw new NotFoundError('USER_NOT_FOUND', 'User record not found')
    if (source === 'widget' && (person.type !== 'user' || person.role !== 'user')) {
      return null
    }

    const hasProfile = profile.name !== undefined || profile.image !== undefined
    if (hasProfile) {
      const [current] = await tx
        .select({ name: user.name, image: user.image })
        .from(user)
        .where(eq(user.id, userId))
        .for(updates.emailVerified === true ? 'update' : 'no key update')
      if (!current) throw new NotFoundError('USER_NOT_FOUND', 'User record not found')
      if (profile.name !== undefined && profile.name !== current.name) updates.name = profile.name
      if (profile.image !== undefined && profile.image !== current.image)
        updates.image = profile.image
    }

    const changed = Object.keys(updates).length > 0
    if (changed && source === 'api') updates.updatedAt = new Date()
    const fields = changed ? await writeUserUpdates(userId, updates, wasVerified, tx) : []
    if (created || hasProfile) await syncPrincipalFromAccount(tx, userId, created ? 'all' : profile)
    return { fields, created, principalId: person.id }
  })
}

/** A teammate's language is theirs: no host app sets it. */
async function isTeammate(userId: UserId): Promise<boolean> {
  const holder = await db.query.principal.findFirst({
    where: eq(principal.userId, userId),
    columns: { role: true },
  })
  return isTeamMember(holder?.role)
}

/**
 * Identify (create or update) a portal user by email.
 *
 * - If the user exists: update name, image, emailVerified, and merge attributes.
 * - If the user does not exist: create user + principal with role='user'.
 *
 * Attributes must be configured in Settings > User Attributes before they can be set.
 */
export async function identifyPortalUser(
  input: IdentifyPortalUserInput
): Promise<IdentifyPortalUserResult> {
  const normalizedEmail = input.email.trim().toLowerCase()
  const defaultName = input.name || normalizedEmail.split('@')[0]

  const { validAttrs, attrRemovals } = await validateInputAttributes(input.attributes)
  // The language the caller's app uses for this person, when Quackback has
  // it; any other tag records nothing. It is only ever the detected language.
  const detectedLocale = input.language ? normalizeLocale(input.language) : null

  // Set when this call vouches for the email: created verified, or an
  // existing user flipped false -> true. Surfaced so the caller can audit
  // the assertion with the acting API credential.
  let emailVerifiedAsserted = false

  // Apply updates to an existing user record and sync the principal
  async function applyUpdates(record: {
    id: UserId
    name: string
    email: string | null
    image: string | null
    emailVerified: boolean
    metadata: string | null
    createdAt: Date
    detectedLocale: string | null
  }) {
    const userUpdates: Record<string, unknown> = {}
    if (
      detectedLocale &&
      detectedLocale !== record.detectedLocale &&
      !(await isTeammate(record.id))
    ) {
      userUpdates.detectedLocale = detectedLocale
      userUpdates.detectedLocaleAt = new Date()
    }
    if (input.emailVerified !== undefined && input.emailVerified !== record.emailVerified) {
      userUpdates.emailVerified = input.emailVerified
      if (input.emailVerified) emailVerifiedAsserted = true
    }
    // Merge attributes and externalId into metadata
    const metadataUpdates = { ...validAttrs }
    const metadataRemovals = [...attrRemovals]
    if (input.externalId !== undefined) {
      if (input.externalId === null) {
        metadataRemovals.push(EXTERNAL_ID_KEY)
      } else {
        metadataUpdates[EXTERNAL_ID_KEY] = input.externalId
      }
    }
    if (Object.keys(metadataUpdates).length > 0 || metadataRemovals.length > 0) {
      userUpdates.metadata = metadataMergeSql(metadataUpdates, metadataRemovals)
    }

    const result = await writeIdentifyUpdates(
      record.id,
      userUpdates,
      record.emailVerified,
      input,
      'api'
    )
    if (!result) throw new NotFoundError('USER_NOT_FOUND', 'User record not found')
    if (Object.keys(userUpdates).length > 0) {
      await reevaluateSegmentsForPerson(
        { userId: record.id },
        [
          ...changedPersonFields(userUpdates, record.metadata, metadataUpdates, metadataRemovals),
          ...result.fields,
        ],
        'identify'
      )
    }

    // Re-read to get updated values — record must exist since we just updated it
    const updated = await db.query.user.findFirst({
      where: eq(user.id, record.id),
      columns: USER_COLUMNS,
    })
    if (!updated) {
      throw new Error(`Failed to re-read user ${record.id} after update`)
    }
    return { userRecord: updated, principalId: result.principalId, created: result.created }
  }

  // Try to find existing user
  let existing = await db.query.user.findFirst({
    where: eq(user.email, normalizedEmail),
    columns: USER_COLUMNS,
  })

  let identified: Awaited<ReturnType<typeof applyUpdates>>
  if (existing) {
    identified = await applyUpdates(existing)
  } else {
    const initialMeta: Record<string, unknown> = { ...validAttrs }
    if (input.externalId) initialMeta[EXTERNAL_ID_KEY] = input.externalId
    const metadata = Object.keys(initialMeta).length > 0 ? JSON.stringify(initialMeta) : null

    try {
      identified = await db.transaction(async (tx) => {
        const [createdUser] = await tx
          .insert(user)
          .values({
            id: generateId('user'),
            name: defaultName,
            email: normalizedEmail,
            emailVerified: input.emailVerified ?? false,
            image: input.image ?? null,
            metadata,
            detectedLocale,
            detectedLocaleAt: detectedLocale ? new Date() : null,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .returning()
        const person = await createPrincipal(
          {
            userId: createdUser.id,
            role: 'user',
            displayName: accountDisplayName(defaultName, normalizedEmail),
            avatarUrl: input.image ?? null,
          },
          tx
        )
        return { userRecord: createdUser, principalId: person.id, created: true }
      })
      if (input.emailVerified === true) emailVerifiedAsserted = true
    } catch (err) {
      // Handle concurrent insert race condition (unique constraint on email)
      if (isUniqueViolation(err)) {
        existing = (await db.query.user.findFirst({
          where: eq(user.email, normalizedEmail),
          columns: USER_COLUMNS,
        }))!
        identified = await applyUpdates(existing)
      } else {
        throw err
      }
    }
  }

  const { userRecord, principalId, created } = identified
  if (!existing) await reevaluateSegmentsForNewcomer({ principalId }, 'identify')

  return {
    principalId,
    userId: userRecord.id,
    name: userRecord.name ?? defaultName,
    email: userRecord.email ?? normalizedEmail, // identify always provides email
    image: userRecord.image ?? null,
    emailVerified: userRecord.emailVerified,
    externalId: extractExternalId(userRecord.metadata ?? null),
    attributes: parseUserAttributes(userRecord.metadata ?? null),
    createdAt: userRecord.createdAt,
    language: personLanguageOf({
      chosen: userRecord.preferredLanguage,
      detected: userRecord.detectedLocale,
      identityProvider: userRecord.locale,
    }),
    created,
    emailVerifiedAsserted,
  }
}

/**
 * Update an existing portal user's profile and attributes.
 *
 * Only updates fields that are provided in the input.
 * Attributes must be configured in Settings > User Attributes before they can be set.
 */
export async function updatePortalUser(
  principalId: PrincipalId,
  input: UpdatePortalUserInput
): Promise<UpdatePortalUserResult> {
  // Keep the missing-user response ahead of attribute validation. Read
  // workspace attributes before taking any locks, then recheck the ID.
  if (input.attributes && Object.keys(input.attributes).length > 0) {
    await portalAccountId(principalId)
  }
  const attributes = await validateInputAttributes(input.attributes)
  const { updated, fields } = await db.transaction((tx) =>
    savePortalUser(tx, principalId, input, attributes)
  )
  if (fields.length > 0) await reevaluateSegmentsForPerson({ principalId }, fields, 'api_update')

  return {
    principalId,
    userId: updated.id,
    name: updated.name ?? updated.email?.split('@')[0] ?? 'User',
    email: updated.email,
    image: updated.image ?? null,
    emailVerified: updated.emailVerified,
    externalId: extractExternalId(updated.metadata ?? null),
    attributes: parseUserAttributes(updated.metadata ?? null),
    createdAt: updated.createdAt,
    language: personLanguageOf({
      chosen: updated.preferredLanguage,
      detected: updated.detectedLocale,
      identityProvider: updated.locale,
    }),
  }
}

async function portalAccountId(principalId: PrincipalId, tx?: Transaction): Promise<UserId> {
  const query = (tx ?? db)
    .select({ userId: principal.userId })
    .from(principal)
    .where(and(eq(principal.id, principalId), eq(principal.role, 'user')))
  const [person] = await (tx ? query.for('no key update') : query)
  if (!person?.userId) {
    throw new NotFoundError(
      'USER_NOT_FOUND',
      `Portal user with principal ID ${principalId} not found`
    )
  }
  return person.userId
}

async function savePortalUser(
  tx: Transaction,
  principalId: PrincipalId,
  input: UpdatePortalUserInput,
  { validAttrs, attrRemovals }: Awaited<ReturnType<typeof validateInputAttributes>>
) {
  // As in removal, lock the person before the account. If a removal or
  // promotion has won, the old portal ID no longer authorizes an edit.
  const userId = await portalAccountId(principalId, tx)
  const [userRecord] = await tx
    .select({
      name: user.name,
      email: user.email,
      image: user.image,
      emailVerified: user.emailVerified,
      preferredLanguage: user.preferredLanguage,
      metadata: user.metadata,
    })
    .from(user)
    .where(eq(user.id, userId))
    .for(input.emailVerified === true ? 'update' : 'no key update')
  if (!userRecord) throw new NotFoundError('USER_NOT_FOUND', 'User record not found')

  const userUpdates: Record<string, unknown> = {}
  if (input.name !== undefined && input.name !== userRecord.name) userUpdates.name = input.name
  if (input.image !== undefined && input.image !== userRecord.image) userUpdates.image = input.image
  if (input.emailVerified !== undefined && input.emailVerified !== userRecord.emailVerified) {
    userUpdates.emailVerified = input.emailVerified
  }
  if (input.language !== undefined && input.language !== userRecord.preferredLanguage) {
    userUpdates.preferredLanguage = input.language
  }
  // Merge attributes and externalId into metadata
  const metadataUpdates = { ...validAttrs }
  const metadataRemovals = [...attrRemovals]
  if (input.externalId !== undefined) {
    if (input.externalId === null) {
      metadataRemovals.push(EXTERNAL_ID_KEY)
    } else {
      metadataUpdates[EXTERNAL_ID_KEY] = input.externalId
    }
  }
  if (Object.keys(metadataUpdates).length > 0 || metadataRemovals.length > 0) {
    userUpdates.metadata = metadataMergeSql(metadataUpdates, metadataRemovals)
  }

  const fields: PersonField[] = []
  if (Object.keys(userUpdates).length > 0) {
    userUpdates.updatedAt = new Date()
    const alsoChanged = await writeUserUpdates(userId, userUpdates, userRecord.emailVerified, tx)
    fields.push(
      ...changedPersonFields(userUpdates, userRecord.metadata, metadataUpdates, metadataRemovals),
      ...alsoChanged
    )
  }

  const principalUpdates: { displayName?: string; avatarUrl?: string | null } = {}
  if (input.name !== undefined) {
    const person = await tx.query.principal.findFirst({
      where: eq(principal.id, principalId),
      columns: { displayName: true },
    })
    const displayName = nextDisplayName(input.name, userRecord.email, person?.displayName)
    if (displayName) principalUpdates.displayName = displayName
  }
  if (input.image !== undefined) principalUpdates.avatarUrl = input.image
  if (Object.keys(principalUpdates).length > 0) {
    await updatePrincipalFields({ principalId }, principalUpdates, {
      executor: tx,
      guards: { onlyRole: 'user' },
    })
  }

  const updated = await tx.query.user.findFirst({
    where: eq(user.id, userId),
    columns: USER_COLUMNS,
  })
  if (!updated) throw new NotFoundError('USER_NOT_FOUND', 'User record not found')
  return { updated, fields }
}
