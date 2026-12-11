/**
 * The cards of Settings > Languages. A workspace with one language sees only
 * the list, since there is nothing to translate into yet.
 */
import { AutomaticTranslationsCard } from './automatic-translations-card'
import { GlossaryCard } from './glossary-card'
import { SupportedLanguagesCard } from './supported-languages-card'
import { useLanguageSettings } from './use-language-settings'

export function LanguagesCards() {
  const view = useLanguageSettings()
  return (
    <>
      <SupportedLanguagesCard view={view} />
      {view.languages.length > 0 && (
        <>
          <AutomaticTranslationsCard view={view} />
          <GlossaryCard view={view} />
        </>
      )}
    </>
  )
}
