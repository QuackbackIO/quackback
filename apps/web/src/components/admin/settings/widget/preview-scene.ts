import type { IntlShape } from 'react-intl'
import type { ReplyPreview } from '../../../../../../../packages/widget/src/core/reply-preview-card'
import type { WhatsNew } from '../../../../../../../packages/widget/src/core/whats-new-card'

/** What the closed preview shows above its launcher. */
export type PreviewMoment = 'greeting' | 'reply' | 'update'

export type ReplyAlerts = 'badge' | 'preview' | 'full'

/** How new updates show on the launcher: a card above it, or a dot on it. */
export type LauncherUpdates = 'card' | 'dot'

/** Everything the preview sets on its launcher for one moment. */
export interface LauncherScene {
  greeting: string
  reply: ReplyPreview | null
  whatsNew: WhatsNew | null
  /** The badge: every unread item, of which `unreadUpdates` are updates. */
  unread: number
  unreadUpdates: number
}

const SAMPLE_AUTHOR = 'Alex'
const SAMPLE_UPDATES = 2

/**
 * Generic sample data for one moment, in the words the widget frame uses, so
 * the preview never depends on the admin's own conversations or read state.
 * One card at a time: a moment clears the others.
 */
export function buildPreviewScene(
  intl: IntlShape,
  opts: {
    moment: PreviewMoment
    greeting: string
    replyAlerts: ReplyAlerts
    updates: LauncherUpdates
    teamName: string
    now: Date
  }
): LauncherScene {
  const none = { greeting: '', reply: null, whatsNew: null, unread: 0, unreadUpdates: 0 }
  switch (opts.moment) {
    case 'greeting':
      return { ...none, greeting: opts.greeting }
    case 'reply':
      return {
        ...none,
        reply: opts.replyAlerts === 'badge' ? null : sampleReply(intl, opts),
        unread: 1,
      }
    case 'update':
      return {
        ...none,
        whatsNew: opts.updates === 'card' ? sampleUpdate(intl, opts.now) : null,
        unread: SAMPLE_UPDATES,
        unreadUpdates: SAMPLE_UPDATES,
      }
  }
}

function sampleReply(
  intl: IntlShape,
  opts: { replyAlerts: ReplyAlerts; teamName: string; now: Date }
): ReplyPreview {
  const name = SAMPLE_AUTHOR
  const team = opts.teamName.trim()
  const announce = intl.formatMessage(
    { id: 'widget.replyPreview.announce', defaultMessage: 'New reply from {name}' },
    { name }
  )
  return {
    conversationId: 'preview',
    author: { name, firstName: name, avatarUrl: null },
    teamName: team,
    messages: [
      {
        id: 'preview-reply',
        text: intl.formatMessage({
          id: 'settings.widget.preview.sample.reply',
          defaultMessage:
            'Thanks for waiting. That is fixed now, so your export should include every row. Could you try it again and tell me if the file opens? If anything still looks off, send me a screenshot and I will take another look.',
        }),
        createdAt: opts.now.toISOString(),
      },
    ],
    recent: [],
    count: 1,
    card: true,
    full: opts.replyAlerts === 'full',
    title: null,
    strings: {
      header: team
        ? intl.formatMessage(
            { id: 'widget.replyPreview.header', defaultMessage: '{name} from {team}' },
            { name, team }
          )
        : name,
      replyTo: intl.formatMessage(
        { id: 'widget.replyPreview.replyTo', defaultMessage: 'Reply to {name}…' },
        { name }
      ),
      newReplies: intl.formatMessage(
        {
          id: 'widget.replyPreview.newReplies',
          defaultMessage: '{count, plural, one {# new reply} other {# new replies}}',
        },
        { count: 1 }
      ),
      dismiss: intl.formatMessage({ id: 'widget.whatsNew.dismiss', defaultMessage: 'Dismiss' }),
      label: announce,
      announce,
    },
  }
}

function sampleUpdate(intl: IntlShape, now: Date): WhatsNew {
  return {
    count: SAMPLE_UPDATES,
    entry: {
      id: 'preview-update',
      title: intl.formatMessage({
        id: 'settings.widget.preview.sample.updateTitle',
        defaultMessage: 'Your next update',
      }),
      excerpt: intl.formatMessage({
        id: 'settings.widget.preview.sample.updateExcerpt',
        defaultMessage: 'Your newest published update shows here, cut to two lines of its text.',
      }),
      publishedAt: now.toISOString(),
      date: intl.formatDate(now, { month: 'short', day: 'numeric', year: 'numeric' }),
    },
    strings: {
      pill: intl.formatMessage(
        {
          id: 'widget.whatsNew.count',
          defaultMessage: '{count, plural, one {# new update} other {# new updates}}',
        },
        { count: SAMPLE_UPDATES }
      ),
      action: intl.formatMessage({
        id: 'widget.whatsNew.action',
        defaultMessage: "See what's new",
      }),
      dismiss: intl.formatMessage({ id: 'widget.whatsNew.dismiss', defaultMessage: 'Dismiss' }),
      label: intl.formatMessage({
        id: 'widget.launcher.changelog.heading',
        defaultMessage: "What's new",
      }),
    },
  }
}
