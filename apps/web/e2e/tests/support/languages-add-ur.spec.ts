/**
 * Urdu as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Urdu reads right to left, so its pages
 * mirror; the LANG-RTL specs also run in Urdu (LANG-RTL-1-ur and the rest).
 * Its dates use the Gregorian calendar and Latin digits.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'ur',
  tag: 'ur-PK',
  article: {
    collection: 'آغاز',
    title: 'پاس ورڈ دوبارہ ترتیب دینے کا طریقہ',
    body: 'اکاؤنٹ کی ترتیبات کھولیں اور پاس ورڈ دوبارہ ترتیب دیں کو منتخب کریں۔',
    query: 'پاس ورڈ',
    miss: 'انوائس',
  },
})
