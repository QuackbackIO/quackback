/**
 * Hindi as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Hindi articles are indexed with Postgres's
 * Hindi search config; its dates use the Gregorian calendar and Latin digits.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'hi',
  tag: 'hi-IN',
  article: {
    collection: 'शुरुआत',
    title: 'पासवर्ड रीसेट करने का तरीका',
    body: 'खाता सेटिंग खोलें और पासवर्ड रीसेट चुनें।',
    query: 'पासवर्ड',
    miss: 'इनवॉइस',
  },
})
