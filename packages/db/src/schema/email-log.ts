import { pgTable, varchar, text, timestamp, boolean, index } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumnNullable } from '@quackback/ids/drizzle'

export const emailLog = pgTable(
  'email_log',
  {
    id: typeIdWithDefault('emaillog')('id').primaryKey(),
    direction: varchar('direction', { length: 16 }).notNull(),
    emailType: varchar('email_type', { length: 64 }).notNull(),
    provider: varchar('provider', { length: 32 }),
    messageId: text('message_id'),
    providerMessageId: text('provider_message_id'),
    principalId: typeIdColumnNullable('principal')('principal_id'),
    address: text('address').notNull(),
    subject: text('subject'),
    conversationId: typeIdColumnNullable('conversation')('conversation_id'),
    ticketId: typeIdColumnNullable('ticket')('ticket_id'),
    postId: typeIdColumnNullable('post')('post_id'),
    status: varchar('status', { length: 16 }).notNull(),
    error: text('error'),
    billable: boolean('billable').notNull().default(false),
    /** Why it was sent (packages/email/src/purposes.ts). Null on inbound and raw mail. */
    purpose: text('purpose'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('email_log_created_idx').on(t.createdAt),
    index('email_log_conversation_idx').on(t.conversationId),
    index('email_log_month_billable_idx')
      .on(t.createdAt)
      .where(sql`"direction" = 'outbound' AND "status" = 'sent' AND "billable" = true`),
    index('email_log_purpose_sent_idx')
      .on(t.purpose, t.createdAt)
      .where(sql`"purpose" IS NOT NULL AND "status" = 'sent'`),
  ]
)
