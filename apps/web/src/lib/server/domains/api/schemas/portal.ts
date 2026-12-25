import { resource } from './resource'
import {
  conflictErrors,
  validationErrors,
  limitResponse,
  PortalInviteLimitErrorSchema,
} from './errors'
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
    errors: conflictErrors('STALE_REVIEW'),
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
    errors: conflictErrors('STALE_REVIEW'),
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
    description:
      'Filter by stored status. The daily job marks invitations as expired. Until it runs, check expiresAt on pending and held invitations.',
    query: invitationPage,
    data: z.array(invitation),
  },
  post: {
    summary: 'Email a portal invitation to up to 50 customers',
    description:
      'Pass emails and an optional message in private JSON. Inspect every result before retrying. This grants portal access only. If held is true, the daily limit has been reached. The system saves the invitation and sends it automatically if the limit allows before it expires.',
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
    summary: 'Cancel a pending or held portal invitation and revoke its links',
    data: z.object({ inviteId: id, status: text }),
  },
})
resource('/portal/invitations/{invitationId}/resend', 'Portal', {
  post: {
    summary: 'Renew a pending invitation and email the customer',
    description:
      'Resend only a pending invitation before it expires. If the daily limit has been reached, you get 402. A held invitation returns 409. The system sends it automatically if the limit allows before it expires. Once the daily job marks an invitation as expired, resend returns 404.',
    data: z.object({ inviteId: id, emailSent: b }),
    errors: {
      ...validationErrors('INVITE_EXPIRED'),
      402: limitResponse(PortalInviteLimitErrorSchema),
      ...conflictErrors('INVITE_HELD', 'INVITE_EXPIRED'),
    },
  },
})
