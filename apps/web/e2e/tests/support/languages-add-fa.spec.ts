/**
 * Persian as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Persian reads right to left, so its pages
 * mirror; the LANG-RTL specs also run in Persian (LANG-RTL-1-fa and the
 * rest). Its dates use the Gregorian calendar and Latin digits.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'fa',
  tag: 'fa-IR',
  article: {
    collection: 'شروع کار',
    title: 'چگونه رمز عبور را بازنشانی کنیم',
    body: 'تنظیمات حساب را باز کنید و بازنشانی رمز عبور را انتخاب کنید.',
    query: 'رمز عبور',
    miss: 'فاکتور',
  },
})
