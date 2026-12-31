/** Keep customer threads independent of inbox-only controls and internal notes. */
import { SparklesIcon } from '@heroicons/react/24/outline'
import { AttachmentList } from '@/components/shared/files/attachment-list'
import { isJumboEmojiMessage, JUMBO_EMOJI_CLASS } from '@/lib/shared/conversation/jumbo-emoji'
import { RichTextContent } from '@/components/ui/rich-text-content'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'
import { EmbedHydration } from '@/components/shared/embed-hydration'
import { MessageMarkdown } from '@/components/shared/conversation/message-markdown'
import { PlainTextMessage } from '@/components/shared/conversation/plain-text-message'
import type { EmbedOpenMode } from '@/components/shared/quackback-embed-card'
import { LinkPreviews } from '@/components/shared/link-preview-card'
import { cn } from '@/lib/shared/utils'
import type { TiptapContent } from '@/lib/shared/db-types'
import type {
  ConversationAttachment,
  ConversationMessageCitation,
} from '@/lib/shared/conversation/types'
import {
  AssistantSourcesTrace,
  AssistantAnswer,
} from '@/components/shared/conversation/assistant-turn'
import {
  bubbleClasses,
  bubbleContentTextClass,
  EditedMark,
  hasBubbleBody,
  isPlainTextEmail,
  visibleRichBody,
} from './message-bubble-parts'

interface VisitorMessageBubbleProps {
  content: string
  /** Rich TipTap doc (inline images / post embeds). When present it renders in
   *  place of the plain-text `content`; messages without it keep the text path. */
  contentJson?: TiptapContent | null
  /** The message arrived by email. One with no rich document is plain text and
   *  is shown as typed instead of being read as Markdown. */
  viaEmail?: boolean
  /** 'peer' = agent/assistant (left, muted bubble + attribution below);
   *  'self' = the visitor (right, brand bubble). */
  side?: 'peer' | 'self'
  authorName?: string
  /** Attribution label for the visitor's OWN ('self') messages — e.g. a
   *  localized "You". When set (with or without `time`), the self side gets a
   *  right-aligned "You · time" line mirroring the peer side; omit it to keep
   *  the self bubble bare (the live-messenger default). */
  selfLabel?: string
  /** Marks the author as the AI assistant in the attribution line. */
  isAssistant?: boolean
  attachments?: ConversationAttachment[]
  /** The message's id and raw ISO send time — only read when `attachments`
   *  is non-empty, to build the file viewer's whole-conversation gallery
   *  context (`sentAt` is distinct from the already-localized `time` label
   *  below, which the attribution line renders). */
  messageId?: string
  sentAt?: string
  /** KB sources for an AI reply. When present, a collapsed sources trace renders
   *  above the bubble and inline [n] markers in `content` become citation dots. */
  citations?: ConversationMessageCitation[]
  time?: string
  /** Localized "(edited)" mark for a message whose body was edited; omitted
   *  when it never was. */
  editedLabel?: string
  linkPreviews?: boolean
  getAuthHeaders?: () => Record<string, string>
  embedOpenMode?: EmbedOpenMode
  /** Narrow surfaces (the widget): attachment cards render as compact rows.
   *  The wide portal support page leaves this at its default. */
  compact?: boolean
}

/**
 * A single visitor-facing message: a rounded bubble — muted on the left for the
 * team and assistant with a small attribution line below ("Name · time", or
 * "✨ Name AI · time" for the assistant), brand-colored on the right for the
 * visitor — matching the modern messenger bubble language. Lone-emoji messages
 * render large without a bubble.
 */
export function VisitorMessageBubble({
  content,
  contentJson,
  viaEmail = false,
  side = 'peer',
  authorName,
  selfLabel,
  isAssistant = false,
  attachments,
  messageId,
  sentAt,
  citations,
  time,
  editedLabel,
  linkPreviews = false,
  getAuthHeaders,
  embedOpenMode = 'newTab',
  compact = false,
}: VisitorMessageBubbleProps) {
  const self = side === 'self'
  const jumbo = isJumboEmojiMessage(content, contentJson)
  const richBody = visibleRichBody(contentJson)
  // An attachment-only message shows its attachments with no empty bubble.
  const hasBody = hasBubbleBody(content, richBody)
  // Quackback AI's turns render as Markdown, with
  // inline citation dots + a sources trace only when the answer was grounded.
  const isAiReply = !self && isAssistant
  const cited = isAiReply && citations && citations.length > 0 ? citations : null
  return (
    <div
      // The scroll/flash target for "jump to message" deep-links, matching
      // the admin thread's AgentMessageBubble root.
      data-message-id={messageId}
      className={self ? 'flex flex-col items-end' : 'flex flex-col items-start'}
    >
      {cited && <AssistantSourcesTrace citations={cited} />}
      {hasBody && (
        <div className={cn('written', jumbo ? 'max-w-[85%]' : bubbleClasses(side))}>
          {jumbo ? (
            // A lone-emoji message renders large (no bubble chrome).
            <div className={JUMBO_EMOJI_CLASS}>{content}</div>
          ) : richBody ? (
            // Rich message (inline images / post embeds): hydrate embed cards into
            // the static rendered HTML, matching the changelog/inbox surfaces. The
            // widget's iframe origin may differ from the portal's, so an embedded
            // post opens its absolute URL in a new tab there.
            <EmbedHydration openMode={embedOpenMode} getAuthHeaders={getAuthHeaders}>
              <RichTextContent
                content={richBody}
                toHtml={generateEmailContentHTML}
                className={cn('text-sm leading-relaxed', bubbleContentTextClass(side))}
              />
            </EmbedHydration>
          ) : (
            content &&
            (isAiReply ? (
              <AssistantAnswer text={content} citations={cited ?? []} />
            ) : isPlainTextEmail(viaEmail, richBody) ? (
              <PlainTextMessage text={content} />
            ) : (
              <MessageMarkdown text={content} />
            ))
          )}
          {linkPreviews && (
            <LinkPreviews
              content={content}
              contentJson={contentJson}
              getAuthHeaders={getAuthHeaders}
            />
          )}
        </div>
      )}

      {/* Attachments render BELOW the bubble fill, not inside it — same rule
          as the admin thread's AgentMessageBubble, so a file card reads the
          same on the visitor's own gold bubble as on a peer's grey one. */}
      {attachments && attachments.length > 0 && (
        <AttachmentList
          attachments={attachments}
          context={{ senderName: authorName, sentAt, messageId }}
          compact={compact}
          align={self ? 'end' : 'start'}
        />
      )}

      {/* Attribution below the bubble. Peer (team/assistant) shows name · time;
          the assistant's name gets a subtle sparkle + "AI" suffix as one
          cohesive label (skipped when the name already ends in "AI": "Acme AI",
          "Acme ai", "AcmeAI"). Self (the visitor) shows "You · time" only when
          a `selfLabel` is supplied (ticket surfaces opt in; the live messenger
          leaves its own bubbles bare). */}
      {!self && (authorName || time) && (
        <div className="mt-1 px-1">
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground/70">
            {isAssistant && <SparklesIcon className="h-3 w-3 shrink-0" aria-hidden />}
            <span className="written">
              {authorName}
              {isAssistant && !/(?:\b[Aa][Ii]|[a-z]AI)$/.test(authorName ?? '') ? ' AI' : ''}
            </span>
            {time && (
              <>
                {' · '}
                {time}
              </>
            )}
            {editedLabel && (
              <>
                {' '}
                <EditedMark label={editedLabel} />
              </>
            )}
          </p>
        </div>
      )}
      {self && selfLabel && (
        <div className="mt-1 px-1">
          <p className="text-[11px] text-muted-foreground/70">
            {selfLabel}
            {time && (
              <>
                {' · '}
                {time}
              </>
            )}
            {editedLabel && (
              <>
                {' '}
                <EditedMark label={editedLabel} />
              </>
            )}
          </p>
        </div>
      )}
    </div>
  )
}
