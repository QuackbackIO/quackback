import { resource } from './resource'
import {
  surfaceQuery,
  senderSelection,
  emailPreview,
  emailTest,
  addressAdd,
  addressRename,
  supportSelection,
  forwarding,
  clearAddress,
  trust,
} from '../email-delivery-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string(),
  maybe = text.nullable(),
  flag = z.boolean()
const account = z.object({
  id,
  role: text,
  address: maybe,
  senderName: maybe,
  inboundTrust: text,
  forwardingTarget: maybe,
  sendingDomainId: id.nullable(),
  sendingDomain: z.object({ domain: text, status: text }).nullable(),
  createdAt: text,
})
const domain = z.object({
  id,
  domain: text,
  status: text,
  verifiedAt: maybe,
  ownershipDeadline: maybe.optional(),
  mailFromLabel: text,
  dkimMode: text,
  signingKeyPending: flag.optional(),
  autoCheckUntil: maybe,
  lastCheckedAt: maybe,
  preflight: z.object({
    dnsHost: text.optional(),
    zone: text.optional(),
    mailFromFree: flag.optional(),
    checkedAt: text.optional(),
    dmarc: z.object({ found: flag, policy: text.optional() }).optional(),
  }),
  dnsRecords: z.array(
    z.object({
      type: text,
      host: text,
      value: text,
      purpose: text,
      priority: z.number().optional(),
      check: z
        .object({ state: text, checkedAt: text, seen: text.optional(), reason: text.optional() })
        .optional(),
    })
  ),
})
const settings = z.object({
  forwardingAddresses: z.array(text),
  workspaceName: text,
  platformAddress: maybe,
  defaultFrom: maybe,
  addressMode: text,
  sendingPaused: flag,
  inboundRoute: account.nullable(),
  forwardingTargetPermitted: flag.nullable(),
  domains: z.array(domain),
  sendingAddresses: z.array(account.extend({ sendable: flag })),
  senders: z.record(
    text,
    z.object({ mode: text, id: id.optional(), fallbackId: id.optional() }).nullable()
  ),
})

resource('/settings/email/configuration', 'Email', {
  get: {
    summary: 'List current senders, inbound routing and domain verification records',
    data: settings,
  },
})
resource('/settings/email/log', 'Email', {
  get: {
    summary: 'Show the last 50 delivery outcomes without recipients or bodies',
    data: z.array(
      z.object({ id: text, direction: text, emailType: text, status: text, createdAt: text })
    ),
  },
})
resource('/settings/email/sender', 'Email', {
  get: {
    summary: 'Show the resolved sender for a product',
    query: surfaceQuery,
    data: z.object({ from: maybe }),
  },
  put: {
    summary: 'Choose a sender for workspace, support or product mail',
    body: senderSelection,
    data: z.object({ surface: text }),
  },
})
resource('/settings/email/preview', 'Email', {
  get: {
    summary: 'Render a sample email for your account without sending',
    query: emailPreview,
    data: z.object({ subject: text, html: text, text, from: maybe }),
  },
})
resource('/settings/email/test', 'Email', {
  post: {
    summary: 'Send a sample of this email to the key owner',
    description:
      'Requires write:account and write:settings or the write scope of the email purpose.',
    body: emailTest,
    data: z.object({ ok: flag, to: text, subject: text }),
  },
})
resource('/settings/email/addresses/{addressId}/send-test', 'Email', {
  post: {
    summary: 'Send a test from a permitted address to the key owner',
    data: z.object({ from: text, to: text }),
  },
})
resource('/settings/email/addresses', 'Email', {
  post: {
    summary: 'Add a sending address. The first becomes the default',
    body: addressAdd,
    created: true,
    data: account.extend({ madeDefault: flag }),
  },
})
resource('/settings/email/addresses/{addressId}', 'Email', {
  patch: {
    summary: 'Set the display name on a sending address',
    body: addressRename,
    data: account,
  },
  delete: {
    summary: 'Remove a sending address and clear its sender assignments',
    data: z.object({ id, lastOnDomain: z.object({ id, domain: text }).nullable() }),
  },
})
resource('/settings/email/support-sender', 'Email', {
  put: {
    summary: 'Choose the sender for support replies',
    body: supportSelection,
    data: z.object({ surface: text }),
  },
})
resource('/settings/email/sending-domains/{sendingDomainId}/verify', 'Email', {
  post: { summary: 'Restart DNS checks for a sending domain', data: domain },
})
resource('/settings/email/sending-domains/{sendingDomainId}', 'Email', {
  delete: { summary: 'Remove a sending domain and release its plan slot', data: z.object({ id }) },
})
resource('/settings/email/forwarding', 'Email', {
  put: {
    summary: 'Set the forwarded support inbox address',
    description:
      'Add a new address with add or name the current address with previous. With neither option the first address is set.',
    body: forwarding,
    data: account,
  },
  delete: {
    summary: 'Remove a forwarding address and keep the built-in inbox',
    description:
      'Name the address to remove. With no address this removes the first forwarding address.',
    body: clearAddress,
    optionalBody: true,
    data: z.object({ route: account.nullable() }),
  },
})
resource('/settings/email/trust', 'Email', {
  put: { summary: 'Set inbound email trust policy', body: trust, data: account },
})
