import type { ConversationAttachment } from '@/lib/shared/conversation/types'

/**
 * What a server function answers when the file viewer asks for links to a
 * post's files: the files with links that last about an hour, or a refusal as
 * a value (the post is gone, or the reader may not see it).
 */
export type AttachmentLinksResult =
  | { ok: true; attachments: ConversationAttachment[] }
  | { ok: false; code: 'NOT_FOUND' | 'UNAVAILABLE' }
