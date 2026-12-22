import { pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { typeIdColumn } from '@quackback/ids/drizzle'

// A receipt must outlive edits or deletion of its entry. Re-running a release
// job must never republish a deleted announcement. No raw key or body is kept.
export const changelogReleases = pgTable('changelog_releases', {
  keyHash: text('key_hash').primaryKey(),
  payloadDigest: text('payload_digest').notNull(),
  entryId: typeIdColumn('changelog')('entry_id').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
})
