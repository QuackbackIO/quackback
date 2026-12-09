/**
 * The local language detector names a post's language only when it is sure,
 * and never names one the product cannot trust it for.
 */
import { describe, expect, it } from 'vitest'
import { detectPostLanguage } from '../post-language.detect'

const post = (title: string, content = '') => ({ title, content })

describe('detectPostLanguage', () => {
  it.each([
    ['en', post('Dark mode', 'It would be great to have a dark mode, my eyes hurt at night.')],
    ['de', post('Dunkelmodus', 'Bitte einen Dunkelmodus, abends tun mir die Augen weh.')],
    [
      'fr',
      post('Mode sombre', 'Ce serait super d’avoir un mode sombre, j’ai mal aux yeux le soir.'),
    ],
    [
      'es',
      post('Modo oscuro', 'Sería genial tener un modo oscuro, me duelen los ojos por la noche.'),
    ],
    ['pt', post('Modo escuro', 'Seria ótimo ter um modo escuro, os meus olhos doem à noite.')],
    [
      'nl',
      post(
        'Donkere modus',
        'Het zou fijn zijn om een donkere modus te hebben, mijn ogen doen pijn.'
      ),
    ],
    ['pl', post('Tryb ciemny', 'Byłoby świetnie mieć tryb ciemny, wieczorem bolą mnie oczy.')],
    ['ja', post('ダークモード', 'ダークモードがあると嬉しいです。夜は目が疲れます。')],
    ['ko', post('다크 모드', '다크 모드가 있으면 좋겠어요. 밤에 눈이 아파요.')],
    ['he', post('מצב כהה', 'יהיה נהדר לקבל מצב כהה, העיניים שלי כואבות בלילה.')],
    // The product's codes, not the detector's.
    ['nb', post('Slå sammen like innlegg', 'og behold stemmene.')],
    ['fil', post('Dark mode', 'Maganda sana kung may dark mode, sumasakit ang mata ko sa gabi.')],
  ])('names %s', async (language, input) => {
    expect(await detectPostLanguage(input)).toBe(language)
  })

  it.each([
    ['a title alone', post('Merge duplicate posts')],
    ['a word or two', post('Dark mode', 'Please')],
    // Simplified and Traditional Chinese are translated between; the detector names only "zh".
    [
      'Simplified Chinese',
      post('深色模式', '请为仪表板添加深色模式。我晚上工作时眼睛很疼，屏幕太亮了。'),
    ],
    [
      'Traditional Chinese',
      post('深色模式', '請為儀表板新增深色模式。我晚上工作時眼睛很痛，螢幕太亮了。'),
    ],
    // The detector has no Indonesian and calls it Malay.
    [
      'Indonesian',
      post(
        'Mode gelap untuk dasbor',
        'Akan sangat bagus jika ada mode gelap untuk dasbor. Mata saya sakit ketika bekerja pada malam hari.'
      ),
    ],
    // Languages the detector does not know at all.
    [
      'Swahili',
      post(
        'Hali ya giza',
        'Tafadhali ongezeni hali ya giza kwenye dashibodi. Macho yangu yanauma ninapofanya kazi usiku.'
      ),
    ],
    [
      'Mongolian',
      post(
        'Харанхуй горим',
        'Хяналтын самбарт харанхуй горим нэмнэ үү. Шөнө ажиллахад нүд минь өвддөг.'
      ),
    ],
    [
      'Uzbek',
      post(
        'Qorong‘i rejim',
        'Iltimos, boshqaruv paneliga qorong‘i rejim qo‘shing. Kechasi ishlaganimda ko‘zlarim og‘riydi.'
      ),
    ],
    // Close languages it cannot tell apart clearly enough.
    [
      'Russian, close to Ukrainian',
      post('Тёмная тема', 'Было бы здорово иметь тёмную тему, вечером болят глаза.'),
    ],
  ])('is not sure of %s', async (_, input) => {
    expect(await detectPostLanguage(input)).toBeNull()
  })
})
