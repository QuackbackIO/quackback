/**
 * Filipino as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). A Tagalog browser (tl) reads Filipino.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'fil',
  tag: 'fil-PH',
  article: {
    collection: 'Pagsisimula',
    title: 'Paano piliin ang bagong password',
    body: 'Buksan ang mga setting ng account at piliin ang pag-reset ng password.',
    query: 'piliin',
    miss: 'resibo',
  },
})
