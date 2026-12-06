/**
 * The most posts one status change covers (the inbox bulk bar, the Change
 * status dialog's follower count, and the bulk fan-out all hold to it).
 */
export const STATUS_CHANGE_MAX_POSTS = 200

/** What the bulk bar and the dialog say above the cap. */
export const STATUS_CHANGE_TOO_MANY = `Select up to ${STATUS_CHANGE_MAX_POSTS} posts`

/**
 * How long a quick status change (a roadmap drag, a portal team action) holds
 * its followers' notice, so the teammate can add a comment, choose quiet or
 * undo before anyone is told.
 */
export const STATUS_NOTICE_HOLD_SECONDS = 30
export const STATUS_NOTICE_HOLD_MS = STATUS_NOTICE_HOLD_SECONDS * 1000

/** Key of the bulk status change, so the bulk bar can tell a batch is running. */
export const BULK_POST_STATUS_MUTATION_KEY = ['posts', 'bulk-status'] as const
