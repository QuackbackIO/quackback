import { getMainLanguage } from '@/lib/server/domains/settings/settings.service'

/**
 * The language a teammate reads and writes in: the one they set, else the
 * one their browser asked for when they signed in, which their pages are in,
 * else the workspace's default.
 */
export async function teammateLanguageOf(
  teammate: { preferredLanguage: string | null; detectedLocale: string | null } | undefined
): Promise<string> {
  return teammate?.preferredLanguage || teammate?.detectedLocale || (await getMainLanguage())
}
