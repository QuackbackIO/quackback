import { resource } from './resource'
import {
  accessPolicy,
  appearanceChange,
  moderationDefaultSchema,
  invitationPage,
  sendPortalInviteSchema,
} from '../portal-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string(),
  b = z.boolean()
const policy = z.object({
  revision: text,
  visibility: z.enum(['private', 'public']),
  allowedDomains: z.array(text),
  allowedSegmentIds: z.array(id),
  widgetSignIn: b,
  openSignup: b.nullable(),
  allowAnonymous: b,
  support: b,
})
const look = z.object({
  revision: text,
  value: z.object({
    headerName: text,
    theme: z.unknown(),
    customCss: text,
    portal: z.unknown(),
    helpCenter: z.unknown().optional(),
    logo: z.unknown(),
  }),
})
const invitation = z.object({
  id,
  email: text,
  status: text,
  createdAt: text,
  expiresAt: text,
  lastSentAt: text.nullable(),
})
const moderation = z.object({ moderationDefault: moderationDefaultSchema })

resource('/portal/access', 'Portal', {
  get: {
    summary: 'Review portal visibility, approved audiences, signup and anonymous participation',
    description: 'A null openSignup inherits workspace signup policy.',
    data: policy,
  },
  patch: {
    summary: 'Change portal access against the reviewed revision',
    description:
      'Domain and segment arrays replace those lists. Making the portal public can expose existing content. Confirm the new audience before applying.',
    body: accessPolicy,
    data: policy,
  },
})
resource('/portal/appearance', 'Portal', {
  get: {
    summary: 'Show editable design settings and revision',
    description:
      'Help Center fields require read:article and help_center.manage. Workspace icon requires settings.manage.',
    data: look,
  },
  patch: {
    summary: 'Publish changes to the theme, welcome message, links and header atomically',
    description:
      'Review with portal appearance. Help Center updates require write:article and help_center.manage. Publishing an icon requires settings.manage.',
    body: appearanceChange,
    data: look.extend({ parts: z.array(text) }),
  },
})
resource('/moderation/default', 'Moderation', {
  get: { summary: 'Read the default review policy for submitted feedback', data: moderation },
  put: {
    summary: 'Set the default feedback review and decision email policy',
    body: moderationDefaultSchema,
    data: moderation,
  },
})
resource('/portal/invitations', 'Portal', {
  get: {
    summary: 'List customer portal invitations by status',
    query: invitationPage,
    data: z.array(invitation),
  },
  post: {
    summary: 'Email a portal invitation to up to 50 customers',
    description:
      'Pass emails and an optional message in private JSON. Inspect every result before retrying. This grants portal access only. A result with held true is over the daily invitation limit: it is recorded, not emailed, and sent automatically when the limit allows.',
    body: sendPortalInviteSchema,
    data: z.object({
      results: z.array(
        z.object({
          email: text,
          ok: b,
          inviteId: id.optional(),
          emailSent: b.optional(),
          held: b.optional(),
          code: text.optional(),
        })
      ),
    }),
  },
})
resource('/portal/invitations/{invitationId}', 'Portal', {
  delete: {
    summary: 'Revoke pending portal access and outstanding invitation links',
    data: z.object({ inviteId: id, status: text }),
  },
})
resource('/portal/invitations/{invitationId}/resend', 'Portal', {
  post: {
    summary: 'Renew a pending invitation and email the customer',
    description:
      'Refused with 402 once the daily invitation limit is reached, and with 409 for a held invitation, which is sent automatically.',
    data: z.object({ inviteId: id, emailSent: b }),
  },
})
