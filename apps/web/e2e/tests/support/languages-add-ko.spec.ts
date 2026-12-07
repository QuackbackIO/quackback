/**
 * Korean as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Korean writes particles onto the word
 * before them (비밀번호를), so help center search finds the bare word inside
 * the written one.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'ko',
  tag: 'ko-KR',
  article: {
    collection: '시작하기',
    title: '비밀번호를 재설정하는 방법',
    body: '계정 설정을 열고 비밀번호를 재설정하세요.',
    // "비밀번호" (password) is written with its particle: 비밀번호를.
    query: '비밀번호',
    miss: '청구서',
  },
})
