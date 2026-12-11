/**
 * The cards of Settings > Languages. With one language there is nothing
 * to translate into yet: the automatic translations are greyed out, and there
 * is no glossary.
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
      <AutomaticTranslationsCard view={view} />
      {view.languages.length > 0 && <GlossaryCard view={view} />}
    </>
  )
}
