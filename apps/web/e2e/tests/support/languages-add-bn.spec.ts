/**
 * Bengali as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Its dates use the Gregorian calendar and
 * Latin digits (Unicode's default for Bengali is Bengali digits).
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'bn',
  tag: 'bn-BD',
  article: {
    collection: 'শুরু করুন',
    title: 'পাসওয়ার্ড রিসেট করার উপায়',
    body: 'অ্যাকাউন্ট সেটিংস খুলুন এবং পাসওয়ার্ড রিসেট বেছে নিন।',
    query: 'পাসওয়ার্ড',
    miss: 'ইনভয়েস',
  },
})
