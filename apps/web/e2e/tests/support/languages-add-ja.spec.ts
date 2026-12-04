/**
 * Japanese as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Japanese puts no spaces between words, so
 * help center search finds a word inside a run of text.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'ja',
  tag: 'ja-JP',
  article: {
    collection: 'はじめに',
    title: 'パスワードを再設定する方法',
    body: 'アカウント設定を開き、パスワードの再設定を選択してください。',
    // "再設定" (reset) sits inside the run of text with no spaces around it.
    query: '再設定',
    miss: '請求書',
  },
})
