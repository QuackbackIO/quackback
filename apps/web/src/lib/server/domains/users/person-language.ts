/**
 * A person's language as the API and MCP show it: one value with its source
 * (see PersonLanguage). The API and MCP set it for a customer through
 * `updatePortalUser` (`language`), stored as their chosen language.
 */
import type { PrincipalId } from '@quackback/ids'
import { normalizeLocale } from '@/lib/shared/i18n'
import { db, eq, principal, user } from '@/lib/server/db'
import type { PersonLanguage } from './user.types'

/**
 * The user columns a person's language is read from, for a select. A
 * function, so importing this module reads no table (tests mock the db).
 */
export function personLanguageColumns() {
  return {
    chosen: user.preferredLanguage,
    detected: user.detectedLocale,
    identityProvider: user.locale,
  }
}

/**
 * A person's one language and its source: the first of the chosen, the
 * detected and the sign-in provider's language that the product has, as a
 * product language code. A chosen tag the product lacks (a teammate's inbox
 * translation language, say) falls through, as it does for emails.
 */
export function personLanguageOf(facts: {
  chosen: string | null
  detected: string | null
  identityProvider?: string | null
}): PersonLanguage {
  const { chosen, detected } = facts
  const steps = [
    ['chosen', chosen],
    ['detected', detected],
    ['identity_provider', facts.identityProvider],
  ] as const
  for (const [source, value] of steps) {
    const language = value ? normalizeLocale(value) : null
    if (language) return { language, source, chosen, detected }
  }
  return { language: null, source: null, chosen, detected }
}

/** The language of the person behind a principal, or null when it has no user. */
export async function readPersonLanguage(principalId: PrincipalId): Promise<PersonLanguage | null> {
  const [row] = await db
    .select(personLanguageColumns())
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
    .limit(1)
  return row ? personLanguageOf(row) : null
}
