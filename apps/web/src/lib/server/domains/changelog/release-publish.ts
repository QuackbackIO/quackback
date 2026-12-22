import { createHash } from 'node:crypto'
import { createId } from '@quackback/ids'
import { db, changelogEntries, changelogReleases, eq } from '@/lib/server/db'
import { apiWorkspaceId } from '@/lib/server/domains/api/identity'
import { assertApiPermissions, type ApiAuthContext } from '@/lib/server/domains/api/auth'
import { getMainLanguage } from '@/lib/server/domains/settings/settings.service'
import {
  markdownToTiptapJson,
  projectContentJsonToMarkdown,
  hasImageNode,
} from '@/lib/server/markdown-tiptap'
import { buildEventActor } from '@/lib/server/events/dispatch'
import { logger } from '@/lib/server/logger'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ConflictError, PreconditionFailedError, ValidationError } from '@/lib/shared/errors'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { notifyChangelogPublished } from './changelog.service'
import type { ReleaseInput } from '../api/release-contract'

const hash = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

export async function publishRelease(auth: ApiAuthContext, input: ReleaseInput) {
  assertApiPermissions(auth, [PERMISSIONS.CHANGELOG_MANAGE])
  if (auth.importMode)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Release publication is unavailable in bulk import mode.'
    )
  const workspaceId = await apiWorkspaceId()
  if (input.workspaceId !== workspaceId)
    throw new PreconditionFailedError('WRONG_WORKSPACE', 'Check the workspace before publishing.')
  const keyHash = hash([workspaceId, input.key])
  const payloadDigest = hash(
    input.notify === false
      ? ['v2', input.title, input.content, 'silent']
      : ['v1', input.title, input.content]
  )
  const locale = await getMainLanguage()

  const result = await db.transaction(async (tx) => {
    // The unique reservation and the public entry commit together. On a
    // conflict PostgreSQL waits for the winning transaction, so the following
    // statement can read the original receipt even on a different connection.
    const [reservation] = await tx
      .insert(changelogReleases)
      .values({
        keyHash,
        payloadDigest,
        entryId: createId('changelog'),
        publishedAt: new Date(),
      })
      .onConflictDoNothing({ target: changelogReleases.keyHash })
      .returning()
    if (!reservation) {
      const [prior] = await tx
        .select()
        .from(changelogReleases)
        .where(eq(changelogReleases.keyHash, keyHash))
      if (!prior || prior.payloadDigest !== payloadDigest)
        throw new ConflictError(
          'RELEASE_KEY_CONFLICT',
          'A different announcement already owns this release key.'
        )
      return { receipt: prior, created: false }
    }

    // Keyed publication supports static text. It must never rehost an image,
    // promote a staged upload or perform other I/O before reserving the key.
    const markdown = input.content.trim()
    const contentJson = markdownToTiptapJson(markdown)
    if (hasImageNode(contentJson) || isEmptyTiptapDoc(contentJson))
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Supply Markdown text without images or uploads.'
      )
    await tx.insert(changelogEntries).values({
      id: reservation.entryId,
      principalId: auth.principalId,
      title: input.title.trim(),
      content: projectContentJsonToMarkdown(contentJson, markdown),
      contentJson,
      locale,
      publishedAt: reservation.publishedAt,
      notifyOnPublish: input.notify ?? true,
      announceOnLauncher: true,
    })
    return { receipt: reservation, created: true }
  })

  const { entryId, publishedAt } = result.receipt
  // Use the same atomic notifiedAt claim and retry sweep as the editor.
  // A replay returns the original receipt even after an edit or deletion.
  if (result.created) {
    await notifyChangelogPublished(
      entryId,
      buildEventActor({ principalId: auth.principalId })
    ).catch((err) => {
      logger.error(
        { err, changelog_id: entryId },
        'changelog notification deferred to reconciliation'
      )
    })
  }
  return { id: entryId, publishedAt: publishedAt.toISOString(), payloadDigest }
}
