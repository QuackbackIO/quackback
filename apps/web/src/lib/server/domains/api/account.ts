import type { z } from 'zod'
import { db, eq, principal, user } from '@/lib/server/db'
import type { NotificationId } from '@quackback/ids'
import { ForbiddenError } from '@/lib/shared/errors'
import { teammateLanguageOf } from '../settings/teammate-language'
import { changeOwnProfile } from '../principals/own-profile'
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from '../subscriptions/subscription.service'
import { getUnreadCount } from '../notifications/notification.service'
import { listVisible, changeVisible } from '../notifications/visible-inbox'
import { type ApiAuthContext, apiScopeHeld } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { validatedQuery } from './query'
import { parseTypeId } from './validation'
import { bellFilters, type preferencePatch, type profilePatch } from './account-contract'

export function self(auth: ApiAuthContext) {
  if (auth.apiKey.kind !== 'personal' || !auth.scopePrincipalId)
    throw new ForbiddenError('FORBIDDEN', 'A personal API key is required.')
  return auth.scopePrincipalId
}

export async function profileRow(auth: ApiAuthContext) {
  const id = self(auth)
  const [row] = await db
    .select({
      principalId: principal.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      image: user.image,
      imageKey: user.imageKey,
      preferredLanguage: user.preferredLanguage,
      detectedLocale: user.detectedLocale,
    })
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, id))
  if (!row) throw new ForbiddenError('FORBIDDEN', 'The key no longer has a profile.')
  return row
}
export async function profile(auth: ApiAuthContext) {
  const row = await profileRow(auth)
  return {
    principalId: row.principalId,
    name: row.name,
    email: row.email,
    image: row.image,
    hasCustomAvatar: !!row.imageKey,
    language: await teammateLanguageOf(row),
    preferredLanguage: row.preferredLanguage,
  }
}
export async function updateProfile(auth: ApiAuthContext, input: z.infer<typeof profilePatch>) {
  const { userId } = await profileRow(auth)
  await changeOwnProfile(userId, input)
  return profile(auth)
}

export const preferences = (auth: ApiAuthContext) => getNotificationPreferences(self(auth))
export const setPreferences = (auth: ApiAuthContext, input: z.infer<typeof preferencePatch>) =>
  updateNotificationPreferences(self(auth), input)

function viewer(auth: ApiAuthContext) {
  const principalId = self(auth)
  return {
    principalId,
    actor: { ...serviceActorFromApiAuth(auth), principalId },
    sources: {
      feedback: apiScopeHeld(auth, 'read:feedback'),
      chat: apiScopeHeld(auth, 'read:chat'),
      settings: apiScopeHeld(auth, 'read:settings'),
    },
  }
}
export async function unread(auth: ApiAuthContext) {
  const { principalId, actor, sources } = viewer(auth)
  return { count: await getUnreadCount(principalId, actor, sources) }
}
export function notifications(auth: ApiAuthContext, url: URL) {
  const { limit, unreadOnly, cursor } = validatedQuery(url, bellFilters)
  return listVisible(viewer(auth), {
    limit,
    unreadOnly: unreadOnly === 'true',
    cursor: cursor as NotificationId | undefined,
  })
}
const idOf = (id: string) => parseTypeId<NotificationId>(id, 'notification', 'notification ID')
export const markRead = (auth: ApiAuthContext, id: string) =>
  changeVisible(viewer(auth), 'read', idOf(id))
export const markAllRead = (auth: ApiAuthContext) => changeVisible(viewer(auth), 'read')
export const archive = (auth: ApiAuthContext, id: string) =>
  changeVisible(viewer(auth), 'archive', idOf(id))
export const archiveRead = (auth: ApiAuthContext) => changeVisible(viewer(auth), 'archive')
