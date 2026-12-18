/**
 * Malay as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Malay matches help center words as
 * written (Postgres has no Malay stemmer).
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'ms',
  tag: 'ms-MY',
  article: {
    collection: 'Bermula',
    title: 'Cara menetapkan semula kata laluan',
    body: 'Buka tetapan akaun dan pilih tetapkan semula kata laluan.',
    query: 'laluan',
    miss: 'invois',
  },
})
