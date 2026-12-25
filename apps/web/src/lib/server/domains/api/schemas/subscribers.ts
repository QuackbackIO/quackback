import { resource } from './resource'
import { cursorListErrors } from './errors'
import {
  subscriberFilters,
  singleSubscriber,
  subscriberPage,
  importSubscribers,
  choice,
  ownChoice,
} from '../subscribers-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const n = z.number().int().nonnegative()
const tally = z.object({ total: n, imported: n, skipped: n, optedOut: n })
const removed = z.object({ removed: z.boolean() })
const person = {
  id,
  principalId: id,
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  source: z.string(),
  createdAt: z.string(),
}
const subscriber = z.object({
  ...person,
  scope: z.string(),
  componentIds: z.array(id),
  unsubscribedAt: z.string().nullable(),
})
const follow = z.object({ ...person, incidentId: id, incidentTitle: z.string() })
const pending = z.object({
  id,
  email: z.string(),
  scope: z.string(),
  componentCount: n,
  incidentTitle: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
})
const subscription = z.object({
  principalId: id,
  subscribed: z.boolean(),
  source: z.string().nullable(),
  unsubscribedAt: z.string().nullable(),
})

resource('/status/subscribers', 'Status', {
  get: {
    summary: 'List current and opted-out status subscribers',
    query: subscriberFilters,
    errors: cursorListErrors,
    data: z.array(subscriber),
  },
  post: {
    summary: 'Subscribe a consenting account to status updates',
    description:
      'Provide the account email and consent=true by file or stdin. Prior opt-outs and component choices are preserved.',
    body: singleSubscriber,
    data: z.object({ subscribed: z.boolean() }),
  },
})
resource('/status/subscribers/counts', 'Status', {
  get: {
    summary: 'Count active, unsubscribed and pending contacts',
    data: z.object({ total: n, active: n, unsubscribed: n, pending: n }),
  },
})
resource('/status/subscribers/follows', 'Status', {
  get: {
    summary: 'List open incident followers',
    query: subscriberPage,
    errors: cursorListErrors,
    data: z.array(follow),
  },
})
resource('/status/subscribers/pending', 'Status', {
  get: {
    summary: 'List requests waiting for email confirmation',
    query: subscriberPage,
    errors: cursorListErrors,
    data: z.array(pending),
  },
})
resource('/status/subscribers/pending/{subscriptionRequestId}', 'Status', {
  delete: { summary: 'Invalidate a pending email confirmation', data: removed },
})
resource('/status/subscribers/import', 'Status', {
  post: {
    summary: 'Import consenting status subscribers',
    description:
      'Use --file subscribers.csv --consent, or private JSON containing emails and consent=true. Send only addresses with permission to receive this email. Up to 5,000 records. Matches existing accounts, preserves opt-outs, and reports unique addresses. No welcome message is sent.',
    body: importSubscribers,
    data: tally,
  },
})
resource('/status/subscribers/{principalId}', 'Status', {
  delete: { summary: 'Unsubscribe a person from status and incident emails', data: removed },
})
resource('/changelog/subscribers/import', 'Changelog', {
  post: {
    summary: 'Import consenting changelog subscribers',
    description:
      'Use --file subscribers.csv --consent, or private JSON containing emails and consent=true. Send only addresses with permission to receive this email. Up to 5,000 records. Matches existing accounts, preserves opt-outs, and reports unique addresses. No welcome message is sent.',
    body: importSubscribers,
    data: tally,
  },
})
resource('/users/{principalId}/changelog', 'Users', {
  get: { summary: 'Read a person’s changelog subscription', data: subscription },
  patch: {
    summary: 'Change a person’s changelog subscription',
    description:
      'Explicitly setting subscribed=true can restore an opt-out. Include consent=true only if the person has asked to receive updates.',
    body: choice,
    data: subscription,
  },
})
resource('/profile/changelog', 'Profile', {
  get: { summary: 'Read your changelog subscription', data: subscription },
  patch: { summary: 'Change your own changelog subscription', body: ownChoice, data: subscription },
})
