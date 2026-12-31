/** Maximum markdown length for articles, changelog entries and their translations. */
export const MAX_MARKDOWN_LENGTH = 200_000

/** What a writer is told when the markdown is longer. */
export const MARKDOWN_TOO_LONG = `Content must be ${MAX_MARKDOWN_LENGTH.toLocaleString('en-US')} characters or fewer`

/** Allow extra room for translations when parsing. Keep longer input as plain text. */
export const MAX_PARSED_MARKDOWN_LENGTH = 2 * MAX_MARKDOWN_LENGTH
