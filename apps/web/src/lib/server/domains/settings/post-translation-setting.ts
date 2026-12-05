/**
 * What turning on feedback post translation needs: an AI model on the post
 * translation dial, and the AI translation plan feature. Checked when the
 * setting goes from off to on; a workspace that later loses either keeps the
 * setting, and post translation then stops making new translations.
 */
import { ValidationError } from '@/lib/shared/errors'
import { translationModelFor } from '@/lib/server/domains/ai/translate-call'
import { resolveCloudConfig } from './cloud/cloud.service'
import { buildRefusal, isEntitled } from './cloud/entitlements'
import type { StoredCloudConfig } from '@/lib/shared/db-types'

export function assertPostTranslationCanTurnOn(storedCloud: StoredCloudConfig | null): void {
  if (!translationModelFor('postTranslation')) {
    throw new ValidationError(
      'AI_NOT_CONFIGURED',
      'Translating feedback posts needs an AI model (AI_POST_TRANSLATION_MODEL or AI_CHAT_MODEL)'
    )
  }
  const cloud = resolveCloudConfig(storedCloud)
  if (!isEntitled(cloud, 'aiArticleTranslation')) throw buildRefusal(cloud, 'aiArticleTranslation')
}
