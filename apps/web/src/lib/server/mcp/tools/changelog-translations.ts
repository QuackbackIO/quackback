/**
 * Changelog entries' other languages over MCP: the translate_changelog tool,
 * and get_details for an entry in one language. The same service functions as
 * the editor and the REST API.
 */
import { PERMISSIONS } from '@/lib/shared/permissions'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ChangelogId } from '@quackback/ids'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import {
  changelogEntriesInLanguage,
  listChangelogTranslationSummaries,
  markChangelogTranslationUpToDate,
  parseChangelogLocale,
  removeChangelogTranslation,
  requestChangelogAiDraft,
  setChangelogLanguageStatus,
  writeChangelogTranslation,
} from '@/lib/server/domains/changelog/changelog-translation-api'
import type { ChangelogEntryWithDetails } from '@/lib/server/domains/changelog/changelog.types'
import type { McpAuthContext } from '../types'
import { registerTool, jsonResult, errorResult, WRITE } from './helpers'
import { LOCALE_DESCRIBE } from './help-center-translations'

const ACTIONS = ['put', 'publish', 'unpublish', 'delete', 'ai_draft', 'mark_current'] as const

const translateChangelogSchema = {
  changelogId: z.string().describe('Changelog entry TypeID'),
  locale: z
    .string()
    .describe(
      `The language to act on: the default language or one of the supported languages, not the entry's own. ${LOCALE_DESCRIBE}`
    ),
  action: z
    .enum(ACTIONS)
    .describe(
      '"put" writes the version from title and content (Markdown); a new one is a draft unless publish is true. "publish" and "unpublish" change who sees it. "delete" removes it. "ai_draft" has AI draft a language the entry has no version in (never published, never replacing one). "mark_current" says the version already matches the entry.'
    ),
  title: z.string().max(200).optional().describe('put: the title in this language'),
  content: z
    .string()
    .max(50000)
    .optional()
    .describe('put: the body in this language, as Markdown (max 50,000 characters)'),
  publish: z.boolean().optional().describe('put: publish it now (true) or keep it a draft'),
}

type TranslateChangelogArgs = {
  changelogId: string
  locale: string
  action: (typeof ACTIONS)[number]
  title?: string
  content?: string
  publish?: boolean
}

export function registerChangelogTranslationTools(server: McpServer, auth: McpAuthContext) {
  registerTool<TranslateChangelogArgs>(server, auth, {
    name: 'translate_changelog',
    title: 'Translate changelog entry',
    permissions: [PERMISSIONS.CHANGELOG_MANAGE],
    description: `Write, publish or remove a changelog entry's version in another language, or have AI draft one. Readers of that language get the published version; a draft is for the team.

Examples:
- Write and publish German: translate_changelog({ changelogId: "changelog_01abc...", locale: "de", action: "put", title: "Dunkelmodus", content: "Der Dunkelmodus ist da.", publish: true })
- AI draft for French: translate_changelog({ changelogId: "changelog_01abc...", locale: "fr", action: "ai_draft" })
- Already right after an edit: translate_changelog({ changelogId: "changelog_01abc...", locale: "de", action: "mark_current" })`,
    schema: translateChangelogSchema,
    annotations: WRITE,
    scope: 'write:changelog',
    teamOnly: true,
    handler: async (args) => {
      const id = parseTypeId<ChangelogId>(args.changelogId, 'changelog', 'changelog entry ID')
      const locale = parseChangelogLocale(args.locale)
      switch (args.action) {
        case 'put': {
          if (!args.title || !args.content) {
            return errorResult(new Error('put needs a title and content'))
          }
          const translation = await writeChangelogTranslation(
            id,
            locale,
            {
              title: args.title,
              content: args.content,
              ...(args.publish !== undefined
                ? { status: args.publish ? ('published' as const) : ('draft' as const) }
                : {}),
            },
            auth.principalId
          )
          return jsonResult({ changelogId: id, translation })
        }
        case 'publish':
        case 'unpublish': {
          const status = args.action === 'publish' ? 'published' : 'draft'
          const translation = await setChangelogLanguageStatus(id, locale, status)
          return jsonResult({ changelogId: id, translation })
        }
        case 'delete':
          await removeChangelogTranslation(id, locale)
          return jsonResult({ changelogId: id, removedLocale: locale })
        case 'ai_draft':
          return jsonResult({
            changelogId: id,
            locale,
            ...(await requestChangelogAiDraft(id, locale)),
          })
        case 'mark_current':
          return jsonResult({
            changelogId: id,
            translation: await markChangelogTranslationUpToDate(id, locale),
          })
      }
    },
  })
}

/**
 * get_details for a changelog entry: its text in the asked language (its
 * published version there, else its own text), the language the text is in,
 * whether it fell back, and every version it has.
 */
export async function changelogLanguageFields(
  entry: ChangelogEntryWithDetails,
  locale?: string
): Promise<{
  title: string
  content: string | null
  language: string
  fellBack: boolean
  translations: Awaited<ReturnType<typeof listChangelogTranslationSummaries>>
}> {
  const asked = locale ? parseChangelogLocale(locale) : null
  const [texts, translations] = await Promise.all([
    changelogEntriesInLanguage([entry], asked),
    listChangelogTranslationSummaries(entry.id),
  ])
  const text = texts.get(entry.id)!
  return {
    title: text.title,
    // The caller renders the entry's own body; a version's Markdown comes as is.
    content: text.language === entry.locale ? null : text.content,
    language: text.language,
    fellBack: text.fellBack,
    translations,
  }
}
