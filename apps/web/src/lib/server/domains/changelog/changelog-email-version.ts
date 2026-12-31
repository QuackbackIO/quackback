/**
 * The entry text a changelog announcement email carries for one reader's
 * language, chosen when the email is sent so its words and the entry agree:
 * the entry's published version in that language, else its own text, marked
 * with its own language. A language the changelog no longer offers gets the
 * entry's own text. A version published after the entry was announced
 * but before an email went out is the one that email carries.
 *
 * The rendered body is remembered per process by entry, language and the
 * text's last change, so a broadcast renders each language once.
 */
import type { ChangelogId } from '@quackback/ids'
import { htmlLangDir } from '@/lib/shared/document-locale'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { changelogBodyHtml } from './changelog-email-body'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import {
  changelogOffersLanguage,
  getChangelogVersionForLocale,
} from './changelog-translations.service'

export interface ChangelogEmailText {
  title: string
  contentHtml: string
  contentPreview: string
  /** The HTML lang of the text when it is not in the email's language. */
  contentLang?: string
}

/** Rendered bodies by entry, language and last change, per workspace. */
const rendered = new WorkspaceKeyedCache<string>(200)

function remember(key: string, html: string): string {
  rendered.set(key, html)
  return html
}

/** Null when the entry is gone; the caller then sends what the event carried. */
export async function changelogEmailText(
  id: ChangelogId,
  locale: SupportedLocale
): Promise<ChangelogEmailText | null> {
  // A language the changelog no longer offers gets the entry's own text, as
  // its readers do on the changelog page.
  const languages = await getSupportedLanguages()
  const version = await getChangelogVersionForLocale(
    id,
    changelogOffersLanguage(languages, locale) ? locale : null
  )
  if (!version) return null
  const key = `${id}:${version.locale}:${version.updatedAt.toISOString()}`
  const contentHtml =
    rendered.get(key) ?? remember(key, changelogBodyHtml(version.content, version.contentJson))
  return {
    title: version.title,
    contentHtml,
    contentPreview: version.content.slice(0, 200),
    ...(version.locale !== locale
      ? { contentLang: htmlLangDir(version.locale as SupportedLocale).lang }
      : {}),
  }
}
