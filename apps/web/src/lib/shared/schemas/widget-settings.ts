import { z } from 'zod'
import { REPLY_TIMES } from '@/lib/shared/widget/reply-time'

// These links are opened by visitors. Refuse non-web schemes, credentials
// and URL spellings browsers silently normalize to a different destination.
const publicCardLink = z
  .string()
  .url()
  .max(2000)
  .refine((value) => {
    if (!/^https?:\/\/[^/\\\s]/i.test(value) || /[\u0000-\u0020\\]/.test(value)) return false
    const url = URL.parse(value)
    return url !== null && !url.username && !url.password
  }, 'Enter an HTTP or HTTPS link without credentials.')

// AI deployment, routing and office hours have separate permissions. Never
// accept those fields in the general widget settings form.
const messengerConfigInputSchema = z.strictObject({
  welcomeMessage: z.string().max(500).optional(),
  offlineMessage: z.string().max(500).optional(),
  teamName: z.string().max(80).optional(),
  replyTime: z.enum(REPLY_TIMES).optional(),
  // Refuse visitor replies to closed conversations (Messenger only; §4.3).
  preventRepliesWhenClosed: z.boolean().optional(),
  // How an unread reply shows above the closed launcher, and the tab title flash.
  replyAlerts: z.enum(['badge', 'preview', 'full']).optional(),
  titleAlerts: z.boolean().optional(),
})

// heroImageKey is intentionally absent: the hero image is written only via
// saveWidgetHeroImageKeyFn, which owns the S3 object lifecycle.
// Hex-only (or empty = "use brand color"): these values are interpolated into
// inline styles on the public widget, so the boundary must reject anything
// that could smuggle CSS.
const heroColorSchema = z.union([z.literal(''), z.string().regex(/^#[0-9a-f]{6}$/i)])

const widgetHomeConfigSchema = z.strictObject({
  greeting: z.string().max(120).optional(),
  subtitle: z.string().max(200).optional(),
  headerStyle: z.enum(['plain', 'gradient', 'pattern', 'image']).optional(),
  gradient: z
    .strictObject({
      from: heroColorSchema.optional(),
      to: heroColorSchema.optional(),
    })
    .optional(),
  pattern: z.enum(['dots', 'grid', 'mesh', 'waves']).optional(),
  showLogo: z.boolean().optional(),
  showTeamAvatars: z.boolean().optional(),
  cards: z
    .array(
      z
        .strictObject({
          id: z.string().max(64),
          type: z.enum([
            'feedback',
            'new_conversation',
            'article_search',
            'latest_updates',
            'link',
          ]),
          enabled: z.boolean().optional(),
          audience: z.enum(['everyone', 'anonymous', 'identified']).optional(),
          title: z.string().max(80).optional(),
          subtitle: z.string().max(160).optional(),
          url: publicCardLink.optional(),
        })
        // A link card without a URL has nowhere to go.
        .refine((c) => c.type !== 'link' || !!c.url, {
          message: 'Link cards require a URL',
        })
    )
    .max(8)
    .optional(),
})

export const updateWidgetConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  defaultBoard: z.string().max(200).optional(),
  position: z.enum(['bottom-right', 'bottom-left']).optional(),
  launcherGreeting: z.string().max(120).optional(),
  launcherLabel: z.string().max(60).optional(),
  visitorAnalytics: z.boolean().optional(),
  visitorDeviceTracking: z.boolean().optional(),
  tabs: z
    .strictObject({
      feedback: z.boolean().optional(),
      changelog: z.boolean().optional(),
      help: z.boolean().optional(),
      messenger: z.boolean().optional(),
      tickets: z.boolean().optional(),
      home: z.boolean().optional(),
    })
    .optional(),
  changelog: z.strictObject({ announceOnLauncher: z.boolean().optional() }).optional(),
  messenger: messengerConfigInputSchema.optional(),
  home: widgetHomeConfigSchema.optional(),
  translations: z
    .record(
      z
        .string()
        .max(20)
        .regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i),
      z.strictObject({
        welcomeMessage: z.string().max(1000).optional(),
        offlineMessage: z.string().max(1000).optional(),
      })
    )
    .optional(),
})
