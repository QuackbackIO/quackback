/**
 * Vietnamese as an added interface language (area LANG-ADD; the checks are in
 * e2e/support/languages-added.ts). Vietnamese puts spaces between syllables,
 * so help center search matches its words as written.
 */
import { addedLanguageTests } from '../../support/languages-added'

addedLanguageTests({
  code: 'vi',
  tag: 'vi-VN',
  article: {
    collection: 'Bắt đầu',
    title: 'Cách đặt lại mật khẩu',
    body: 'Mở phần cài đặt tài khoản rồi chọn đặt lại mật khẩu.',
    query: 'mật khẩu',
    miss: 'hóa đơn',
  },
})
