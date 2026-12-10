/**
 * The startup backfill that takes teammate mention markup out of stored
 * conversation previews and subjects.
 *
 * Builds before this one wrote a conversation's list preview, and the subject
 * of a conversation a teammate started, from the message's raw markdown, where
 * a mention is a directive holding the teammate's principal id
 * (`[@ id="principal_..." label="Name"]`). The customer sees both in the
 * widget and on the portal.
 *
 * The walk visits only rows whose preview or subject still holds a directive.
 * The preview is recomputed from the newest message the customer can see, the
 * way the send paths now write it, so a preview cut through the middle of a
 * directive is rebuilt whole. The subject may have been renamed since, so it is
 * cleaned in place. `updated_at` is left as it was, and a second run changes
 * nothing.
 *
 * Readers tolerate conversations the walk has not reached: they show the old
 * text until then.
 */
import { sql } from 'drizzle-orm'
import { createId, fromUuid, type ConversationId, type PrincipalId } from '@quackback/ids'
import {
  conversationMessages,
  conversations,
  inArray,
  principal,
  type Transaction,
} from '@/lib/server/db'
import type {
  BackfillDb,
  BackfillFixtureContext,
  BackfillRange,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'
import { mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { newestCustomerVisibleMessage, previewOfStoredMessage } from './conversation.preview'

const NAME = 'conversation-preview-mentions'

/** The opening of a mention directive, as a LIKE pattern. */
const DIRECTIVE_LIKE = '%[@ id="%'

/**
 * Stored text with its mentions written as `@Label`. Text cut through a
 * directive keeps only what comes before the cut.
 */
function cleanInPlace(text: string): string {
  const cleaned = mentionDirectivesToText(text)
  const cut = cleaned.indexOf('[@ id="')
  return cut === -1 ? cleaned : `${cleaned.slice(0, cut).trimEnd()}...`
}

async function step(tx: Transaction, { fromId, toId }: BackfillRange): Promise<void> {
  const rows = (await tx.execute(sql`
    SELECT id, subject, last_message_preview
    FROM conversations
    WHERE id <= ${toId}::uuid
      AND (${fromId}::uuid IS NULL OR id > ${fromId}::uuid)
      AND (last_message_preview LIKE ${DIRECTIVE_LIKE} OR subject LIKE ${DIRECTIVE_LIKE})
  `)) as unknown as Array<{
    id: string
    subject: string | null
    last_message_preview: string | null
  }>

  for (const row of rows) {
    let nextPreview = row.last_message_preview
    if (nextPreview?.includes('[@ id="')) {
      const latest = await newestCustomerVisibleMessage(
        tx,
        fromUuid('conversation', row.id) as ConversationId
      )
      nextPreview = latest ? previewOfStoredMessage(latest) : cleanInPlace(nextPreview)
    }
    const nextSubject = row.subject?.includes('[@ id="') ? cleanInPlace(row.subject) : row.subject
    // Raw SQL with `updated_at` left out of SET: the cleanup is not an edit.
    // Each column is written only while it still holds what was read, so a
    // reply or a rename that lands meanwhile is never overwritten.
    if (nextPreview !== row.last_message_preview) {
      await tx.execute(sql`
        UPDATE conversations
        SET last_message_preview = ${nextPreview}
        WHERE id = ${row.id}::uuid
          AND last_message_preview IS NOT DISTINCT FROM ${row.last_message_preview}
      `)
    }
    if (nextSubject !== row.subject) {
      await tx.execute(sql`
        UPDATE conversations
        SET subject = ${nextSubject}
        WHERE id = ${row.id}::uuid
          AND subject IS NOT DISTINCT FROM ${row.subject}
      `)
    }
  }
}

const ID = 'principal_01m98exay6e8h9qgfsgckp2crm'
const DIRECTIVE = `[@ id="${ID}" label="Quinn Johnson"]`

/**
 * Seed conversations an older build wrote: a preview holding a whole
 * directive, a preview cut through one, a whole and a cut subject, and a
 * preview whose conversation has no message the customer can see. Returns the
 * check that each reads `@Quinn Johnson`, or stops before the cut, with no
 * principal id left.
 */
async function fixture(db: BackfillDb, { ticketUpdatedAt }: BackfillFixtureContext) {
  const visitor = createId('principal') as PrincipalId
  await db
    .insert(principal)
    .values({ id: visitor, role: 'user', type: 'user', createdAt: new Date() })

  const whole = `Looping in ${DIRECTIVE} now`
  const long = `${'a'.repeat(100)} ${DIRECTIVE} and more`
  const seeds = {
    whole: { message: whole, internal: false, preview: whole, subject: null },
    cut: { message: long, internal: false, preview: `${long.slice(0, 117)}...`, subject: null },
    subject: { message: 'Hello', internal: false, preview: 'Hello', subject: `Hi ${DIRECTIVE}` },
    cutSubject: {
      message: 'Hello',
      internal: false,
      preview: 'Hello',
      subject: `Hi ${DIRECTIVE.slice(0, 20)}...`,
    },
    noVisible: { message: whole, internal: true, preview: `Hi ${DIRECTIVE}`, subject: null },
    noVisibleCut: {
      message: whole,
      internal: true,
      preview: `Hi ${DIRECTIVE.slice(0, 20)}...`,
      subject: null,
    },
  }
  const ids = {} as Record<keyof typeof seeds, ConversationId>
  for (const [label, seed] of Object.entries(seeds) as Array<
    [keyof typeof seeds, (typeof seeds)[keyof typeof seeds]]
  >) {
    const id = createId('conversation') as ConversationId
    ids[label] = id
    await db.insert(conversations).values({
      id,
      visitorPrincipalId: visitor,
      channel: 'messenger',
      subject: seed.subject,
      lastMessagePreview: seed.preview,
      updatedAt: ticketUpdatedAt,
    })
    await db.insert(conversationMessages).values({
      conversationId: id,
      senderType: 'agent',
      content: seed.message,
      isInternal: seed.internal,
    })
  }

  return async (check: BackfillDb) => {
    const rows = await check
      .select({
        id: conversations.id,
        subject: conversations.subject,
        preview: conversations.lastMessagePreview,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .where(inArray(conversations.id, Object.values(ids)))
    const of = (label: keyof typeof seeds) => {
      const row = rows.find((r) => r.id === ids[label])
      return { subject: row?.subject ?? null, preview: row?.preview ?? null }
    }
    const cut = of('cut').preview ?? ''
    return (
      rows.length === Object.keys(seeds).length &&
      // The cleanup is not an edit.
      rows.every((r) => r.updatedAt?.getTime() === ticketUpdatedAt.getTime()) &&
      of('whole').preview === 'Looping in @Quinn Johnson now' &&
      cut.includes('@Quinn Johnson') &&
      !cut.includes('principal_') &&
      of('subject').subject === 'Hi @Quinn Johnson' &&
      of('cutSubject').subject === 'Hi...' &&
      of('noVisible').preview === 'Hi @Quinn Johnson' &&
      of('noVisibleCut').preview === 'Hi...'
    )
  }
}

export const conversationPreviewMentionsBackfill: BatchedBackfill = {
  name: NAME,
  // The tables it reads carry these names, with every column it reads, from here on.
  requiresMigration: '0127_conversation_tags_rename',
  table: 'conversations',
  batchSize: 500,
  pauseMs: 50,
  step,
  fixture,
}
