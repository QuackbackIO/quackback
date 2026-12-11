/**
 * What each automatic translation needs to be turned on: an AI model and,
 * for all but conversations, the plan's AI translation. A switch that is on
 * when either goes away stays on and does nothing.
 */
import { ValidationError } from '@/lib/shared/errors'
import type { StoredCloudConfig } from '@/lib/shared/db-types'
import type {
  AutomaticTranslationKind,
  AutomaticTranslationState,
} from '@/lib/shared/language-settings-view'
import type { ChatFeature } from '@/lib/server/domains/ai/models'
import { translationModelFor } from '@/lib/server/domains/ai/translate-call'
import { resolveCloudConfig } from './cloud/cloud.service'
import { buildRefusal, isEntitled } from './cloud/entitlements'

const NEEDS: Record<
  AutomaticTranslationKind,
  { model: ChatFeature; variable: string; plan: boolean }
> = {
  articles: {
    model: 'helpCenterTranslate',
    variable: 'AI_HELP_CENTER_TRANSLATE_MODEL',
    plan: true,
  },
  changelog: {
    model: 'helpCenterTranslate',
    variable: 'AI_HELP_CENTER_TRANSLATE_MODEL',
    plan: true,
  },
  posts: { model: 'postTranslation', variable: 'AI_POST_TRANSLATION_MODEL', plan: true },
  conversations: { model: 'inboxTranslation', variable: 'AI_INBOX_TRANSLATION_MODEL', plan: false },
}

/** Why a translation cannot run, or null when it can. */
export function translationBlockedBy(
  kind: AutomaticTranslationKind,
  storedCloud: StoredCloudConfig | null
): AutomaticTranslationState['blocked'] {
  const needs = NEEDS[kind]
  if (!translationModelFor(needs.model)) return 'no_model'
  if (needs.plan && !isEntitled(resolveCloudConfig(storedCloud), 'aiArticleTranslation')) {
    return 'plan'
  }
  return null
}

export function assertTranslationCanTurnOn(
  kind: AutomaticTranslationKind,
  storedCloud: StoredCloudConfig | null
): void {
  const blocked = translationBlockedBy(kind, storedCloud)
  if (blocked === 'no_model') {
    throw new ValidationError(
      'AI_NOT_CONFIGURED',
      `Automatic translation needs an AI model (${NEEDS[kind].variable} or AI_CHAT_MODEL)`
    )
  }
  if (blocked === 'plan') {
    throw buildRefusal(resolveCloudConfig(storedCloud), 'aiArticleTranslation')
  }
}
