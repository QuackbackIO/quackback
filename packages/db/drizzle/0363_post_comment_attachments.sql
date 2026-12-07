-- @contract: additive
-- Files attached to feedback posts and their comments.
--
-- `files.post_id` / `files.comment_id` name the post or comment a file belongs
-- to, beside the existing `message_id`. A row has at most one owner. Deleting
-- the owner for good clears the column, and the file retention sweep then
-- removes the file; a soft-deleted post or comment keeps its row, so it keeps
-- its files.
--
-- `posts.attachments` / `post_comments.attachments` hold what the post or
-- comment shows for each file (name, type, size, preview), in the shape
-- `conversation_messages.attachments` already uses. Null when there are none.
--
-- The posts and post_comments columns come first. Adding a foreign key to
-- `files` takes a lock on the table it references; taking each table's
-- strongest lock first means no statement here upgrades a lock it already
-- holds while other sessions queue behind it.
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "attachments" jsonb;
--> statement-breakpoint
ALTER TABLE "post_comments" ADD COLUMN IF NOT EXISTS "attachments" jsonb;
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "post_id" uuid
  CONSTRAINT "files_post_id_posts_id_fk"
  REFERENCES "posts"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "comment_id" uuid
  CONSTRAINT "files_comment_id_post_comments_id_fk"
  REFERENCES "post_comments"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_post_id_idx" ON "files" USING btree ("post_id") WHERE "post_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_comment_id_idx" ON "files" USING btree ("comment_id") WHERE "comment_id" IS NOT NULL;
