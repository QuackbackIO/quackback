import { resource } from './resource'
import { cursorListErrors } from './errors'
import { profilePatch, preferencePatch, bellFilters } from '../account-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const s = z.string(),
  b = z.boolean(),
  n = s.nullable()
const profile = z.object({
  principalId: id,
  name: n,
  email: n,
  image: n,
  hasCustomAvatar: b,
  language: s,
  preferredLanguage: n,
})
const item = z.object({
  id,
  type: s,
  title: s,
  body: n,
  postId: id.nullable(),
  commentId: id.nullable(),
  ticketId: id.nullable(),
  conversationId: id.nullable(),
  changelogId: id.nullable(),
  incidentId: id.nullable(),
  readAt: n,
  createdAt: s,
})
const count = z.object({ count: z.number() })
const prefs = z.object({
  emailStatusChange: b,
  emailNewComment: b,
  emailMuted: b,
  matrix: z.record(s, z.record(s, b)).optional(),
})

resource('/profile', 'My account', {
  get: {
    summary: "Show the personal key owner's name, email and language",
    description: 'Personal keys only. No workspace or legacy key access.',
    data: profile,
  },
  patch: {
    summary: 'Update your display name or preferred language',
    description: 'Set language to null to return to the detected language or workspace default.',
    body: profilePatch,
    data: profile,
  },
})
resource('/notifications/preferences', 'Notifications', {
  get: {
    summary: 'Read your email and channel preferences',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: prefs,
  },
  patch: {
    summary: 'Change personal notification preferences',
    description:
      'Only the fields supplied change. Supplying matrix replaces the entire per-channel matrix, except omitted workflow.<id> entries, which keep their value.',
    body: preferencePatch,
    data: prefs,
  },
})
resource('/notifications', 'Notifications', {
  get: {
    summary: 'List your visible notifications, newest first',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    query: bellFilters,
    errors: cursorListErrors,
    data: z.array(item),
  },
})
resource('/notifications/unread', 'Notifications', {
  get: {
    summary: 'Count your unread notifications',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: count,
  },
})
resource('/notifications/{notificationId}/read', 'Notifications', {
  post: {
    summary: 'Mark one notification read',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: count,
  },
})
resource('/notifications/read', 'Notifications', {
  post: {
    summary: 'Mark every visible unread notification read',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: count,
  },
})
resource('/notifications/{notificationId}/archive', 'Notifications', {
  post: {
    summary: 'Archive one notification',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: count,
  },
})
resource('/notifications/archive', 'Notifications', {
  post: {
    summary: 'Archive visible notifications that you have read',
    description:
      'The key owner sees only items they can still open. Include read:feedback, read:chat or read:settings for the corresponding notification types.',
    data: count,
  },
})
