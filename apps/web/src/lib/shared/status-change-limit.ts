/**
 * The most posts one status change covers (the bulk change behind REST and
 * MCP, and the follower count before a change, both hold to it).
 */
export const STATUS_CHANGE_MAX_POSTS = 200

/** What a bulk change answers above the cap. */
export const STATUS_CHANGE_TOO_MANY = `Select up to ${STATUS_CHANGE_MAX_POSTS} posts`

/**
 * How long a quick status change (a roadmap drag, a portal team action) holds
 * its followers' notice, so the teammate can add a comment, choose quiet or
 * undo before anyone is told.
 */
export const STATUS_NOTICE_HOLD_SECONDS = 30
export const STATUS_NOTICE_HOLD_MS = STATUS_NOTICE_HOLD_SECONDS * 1000
