/**
 * Hebrew as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Hebrew reads right to left, so its pages
 * mirror; the LANG-RTL specs also run in Hebrew (LANG-RTL-1-he and the rest).
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'he',
  tag: 'he-IL',
  article: {
    collection: 'תחילת העבודה',
    title: 'איך לאפס את הסיסמה',
    body: 'פתחו את הגדרות החשבון ובחרו באיפוס הסיסמה.',
    query: 'הסיסמה',
    miss: 'חשבונית',
  },
})
