/**
 * The local language detector names a post's language only when it is sure,
 * and never names one the product cannot trust it for.
 */
import { describe, expect, it } from 'vitest'
import { detectPostLanguage, proseOf } from '../post-language.detect'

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
    // Brazilian and European Portuguese are translated between; the detector names only "pt".
    [
      'Portuguese',
      post('Modo escuro', 'Seria ótimo ter um modo escuro, os meus olhos doem à noite.'),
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

  describe('a bug report with English code or logs in it', () => {
    // Short reports in other languages, each with an English log or code
    // pasted in. The log must never make the post English.
    const reports: Array<[string, string, string]> = [
      ['de', 'Fehler nach dem Update', 'Seit dem Update passiert das bei jedem Klick:'],
      ['fr', 'Erreur après la mise à jour', 'Depuis la mise à jour, ça arrive à chaque clic :'],
      ['es', 'Error después de actualizar', 'Desde la actualización pasa esto en cada clic:'],
      ['it', 'Errore dopo l’aggiornamento', 'Dall’aggiornamento succede a ogni clic:'],
      ['nl', 'Fout na de update', 'Sinds de update gebeurt dit bij elke klik:'],
      ['pl', 'Błąd po aktualizacji', 'Od aktualizacji dzieje się to przy każdym kliknięciu:'],
      ['sv', 'Fel efter uppdateringen', 'Sedan uppdateringen händer detta vid varje klick:'],
      ['tr', 'Güncellemeden sonra hata', 'Güncellemeden beri her tıklamada bu oluyor:'],
      ['pt', 'Erro depois da atualização', 'Desde a atualização acontece isso a cada clique:'],
      ['id', 'Error setelah pembaruan', 'Sejak pembaruan, ini terjadi setiap kali saya klik:'],
    ]
    const logs = [
      "TypeError: Cannot read properties of undefined (reading 'id')\n    at PostList.render (post-list.tsx:88:21)\n    at renderWithHooks (react-dom.js:1:2)",
      'Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1595:16)',
      '2026-12-01T10:00:00Z ERROR worker failed to process job: timeout exceeded after 30000ms, retrying',
      'Uncaught (in promise) Error: Request failed with status code 500',
    ]
    const cases = reports.flatMap(([language, title, prose]) =>
      logs.flatMap((log, i) => [
        [`${language}, log ${i + 1} pasted`, language, post(title, `${prose}\n${log}`)] as const,
        [
          `${language}, log ${i + 1} as inline code`,
          language,
          post(title, `${prose}\nConsole: \`${log.split('\n')[0]}\``),
        ] as const,
        [
          `${language}, log ${i + 1} in a code block`,
          language,
          post(title, `${prose}\n\`\`\`\n${log}\n\`\`\``),
        ] as const,
      ])
    )

    it.each(cases)('%s: its own language or nothing, never English', async (_, language, input) => {
      expect([language, null]).toContain(await detectPostLanguage(input))
    })

    // Code-heavy reports in many languages: code blocks, JSON, logs, an
    // inline error, Python, HTML, YAML, a Java stack trace.
    it.each([
      [
        'de',
        post(
          'Fehler beim Import',
          "Beim Import bekomme ich diesen Fehler:\n```\nTypeError: Cannot read properties of undefined (reading 'map')\n    at parseRows (import.js:42:17)\n    at async handleUpload (upload.ts:88:5)\n```\nDie Datei hat 300 Zeilen."
        ),
      ],
      [
        'fr',
        post(
          'Erreur API',
          'Quand j’appelle l’API j’obtiens:\n```json\n{"error":{"code":"VALIDATION_ERROR","message":"title is required","details":[{"path":"title"}]}}\n```\nalors que le titre est bien envoyé.'
        ),
      ],
      [
        'es',
        post(
          'Error en el webhook',
          'El webhook devuelve esto:\n```\nPOST /api/v1/webhooks 500 Internal Server Error\nconnection refused at 10.0.0.12:443\nretrying in 30s\n```\n¿Alguien sabe por qué?'
        ),
      ],
      [
        'de',
        post(
          'Widget lädt nicht',
          '```html\n<script src="https://example.com/widget.js" data-workspace="acme" async></script>\n<div id="feedback-widget"></div>\n```\nDas Widget wird nicht angezeigt.'
        ),
      ],
      [
        'pt',
        post(
          'Erro no SDK',
          '```js\nconst client = new Quackback({ apiKey: process.env.API_KEY })\nawait client.posts.create({ title: "Test", boardId: "b_123" })\n// throws UnauthorizedError: invalid token\n```\nO que estou fazendo de errado?'
        ),
      ],
      [
        'ja',
        post(
          'APIエラー',
          'APIを呼ぶと次のエラーになります。\n```\nError: 401 Unauthorized - invalid api key provided for workspace acme\n```\n設定は正しいはずです。'
        ),
      ],
      [
        'ru',
        post(
          'Ошибка при импорте',
          '```\nERROR: duplicate key value violates unique constraint "posts_pkey"\nDETAIL: Key (id)=(post_01h) already exists.\n```\nЧто делать?'
        ),
      ],
      [
        'it',
        post(
          'Errore di build',
          '```\nnpm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree\nnpm ERR! peer react@"^18.0.0" from @acme/widget@1.2.3\n```\nCome risolvo?'
        ),
      ],
      [
        'nl',
        post(
          'Fout bij inloggen',
          'Ik krijg steeds `Error: invalid_grant: The provided authorization grant is invalid, expired, revoked` bij het inloggen via SSO met Azure AD.'
        ),
      ],
      [
        'pl',
        post(
          'Błąd eksportu',
          '```python\nresponse = requests.get(url, headers={"Authorization": f"Bearer {token}"})\nresponse.raise_for_status()\n# requests.exceptions.HTTPError: 403 Client Error: Forbidden for url\n```\nDlaczego?'
        ),
      ],
      [
        'fr',
        post(
          'Le widget plante',
          '```\nUncaught ReferenceError: Quackback is not defined\n    at HTMLDocument.<anonymous> (index.html:12)\n    at load (widget.min.js:1)\n```'
        ),
      ],
      [
        'de',
        post(
          'Stacktrace',
          '```\njava.lang.NullPointerException: Cannot invoke "String.length()" because "value" is null\n\tat com.acme.FeedbackClient.send(FeedbackClient.java:118)\n\tat com.acme.Main.main(Main.java:22)\n```\nPassiert jedes Mal.'
        ),
      ],
      [
        'es',
        post(
          'Configuración',
          '```yaml\nauth:\n  provider: oidc\n  issuer: https://login.example.com\n  client_id: quackback\n  scopes: [openid, profile, email]\n```\nno funciona'
        ),
      ],
      [
        'en',
        post(
          'Crash on import',
          "```\nTypeError: Cannot read properties of undefined (reading 'map')\n    at parseRows (import.js:42:17)\n```\nHappens with every CSV."
        ),
      ],
      [
        'en',
        post(
          'Error',
          '```\nERROR: duplicate key value violates unique constraint "posts_pkey"\nDETAIL: Key (id)=(post_01h) already exists.\n```'
        ),
      ],
    ])('%s report with code: its own language or nothing', async (language, input) => {
      expect([language, null]).toContain(await detectPostLanguage(input))
    })

    it.each([
      'Request failed with status code 500',
      'Something went wrong. Please try again later or contact support if the problem persists.',
      'Failed to load resource: the server responded with a status of 500 (Internal Server Error)\nSomething went wrong while saving your changes, please reload the page and try again',
    ])('a quoted English message with no log markers is never English: %s', async (message) => {
      for (const [language, title, prose] of reports) {
        expect([language, null]).toContain(
          await detectPostLanguage(post(title, `${prose}\n${message}`))
        )
      }
    })

    it('reads the prose around the code and names it', async () => {
      const report = post(
        'Fehler beim Export der Daten',
        'Seit dem letzten Update bricht der Export jedes Mal ab, wenn ich mehr als ein paar hundert Beiträge exportieren möchte. Im Browser erscheint dann diese Meldung:\n' +
          "TypeError: Cannot read properties of undefined (reading 'id')\n    at PostList.render (post-list.tsx:88:21)"
      )
      expect(await detectPostLanguage(report)).toBe('de')
    })

    it('leaves a post that is only code to the model', async () => {
      const code = post(
        'Error',
        "```\nTypeError: Cannot read properties of undefined (reading 'id')\n    at PostList.render (post-list.tsx:88:21)\n```"
      )
      expect(await detectPostLanguage(code)).toBeNull()
    })
  })
})

describe('proseOf', () => {
  it('drops code blocks, an unclosed one to the end, and inline code', () => {
    expect(
      proseOf(
        post(
          'Titel',
          'eins `inline code` zwei\n```\ncode\n```\ndrei\n~~~\nmore code\n~~~\nvier\n```\nnever closed'
        )
      ).split(/\s+/)
    ).toEqual(['Titel', 'eins', 'zwei', 'drei', 'vier'])
  })

  it('keeps the text of links and words around code-like words', () => {
    expect(
      proseOf(
        post('Titel', 'siehe [die Hilfe](https://example.com/help) und process.env bitte')
      ).split(/\s+/)
    ).toEqual(['Titel', 'siehe', 'die', 'Hilfe', 'und', 'bitte'])
  })

  it('keeps Japanese around code inside it', () => {
    expect(
      proseOf(post('大きなボードのエクスポートが失敗する', '500件以上あるとAPIが失敗します'))
    ).toContain('件以上あると')
  })
})
