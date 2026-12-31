/**
 * The local language detector names a post's language only when it is sure,
 * and never names one the product cannot trust it for.
 */
import { describe, expect, it } from 'vitest'
import {
  detectPostLanguage,
  isEnglishWord,
  loadEnglishWords,
  proseOf,
} from '../post-language.detect'

const post = (title: string, content = '') => ({ title, content })

describe('detectPostLanguage', () => {
  it.each([
    [
      'en',
      post(
        'Add a dark mode to the portal',
        'It would be great to have a dark mode, my eyes hurt at night.'
      ),
    ],
    [
      'de',
      post(
        'Bitte einen dunklen Modus für das Portal',
        'Bitte einen Dunkelmodus, abends tun mir die Augen weh.'
      ),
    ],
    [
      'fr',
      post(
        'Ajouter un mode sombre au portail',
        'Ce serait super d’avoir un mode sombre, j’ai mal aux yeux le soir.'
      ),
    ],
    [
      'es',
      post(
        'Queremos un modo oscuro en el portal',
        'Sería genial tener un modo oscuro, me duelen los ojos por la noche.'
      ),
    ],
    [
      'nl',
      post(
        'Graag een donkere modus voor het portaal',
        'Het zou fijn zijn om een donkere modus te hebben, mijn ogen doen pijn.'
      ),
    ],
    [
      'pl',
      post(
        'Prosimy o ciemny tryb w portalu',
        'Byłoby świetnie mieć tryb ciemny, wieczorem bolą mnie oczy.'
      ),
    ],
    ['ja', post('ダークモード', 'ダークモードがあると嬉しいです。夜は目が疲れます。')],
    [
      'ko',
      post(
        '다크 모드를 추가해 주세요',
        '다크 모드가 있으면 정말 좋겠어요. 밤에 일할 때 눈이 많이 아파요.'
      ),
    ],
    // The product's codes, not the detector's.
    [
      'nb',
      post(
        'Slå sammen like innlegg',
        'Det hadde vært fint å kunne slå sammen like innlegg og beholde stemmene.'
      ),
    ],
    [
      'fil',
      post(
        'Magdagdag ng madilim na tema',
        'Maganda sana kung may madilim na tema, sumasakit ang mata ko sa gabi.'
      ),
    ],
    // No title at all: a long body of plain prose is enough.
    [
      'de',
      post(
        '',
        'Es wäre wirklich schön, wenn das Portal einen dunklen Modus hätte, denn abends ist der Bildschirm sehr hell und mir tun die Augen weh.'
      ),
    ],
  ])('names %s', async (language, input) => {
    expect(await detectPostLanguage(input)).toBe(language)
  })

  it.each([
    ['a title alone', post('Merge duplicate posts')],
    ['a word or two', post('Dark mode', 'Please')],
    ['a body too short to judge', post('Slå sammen like innlegg', 'og behold stemmene.')],
    [
      'a title the detector is unsure of',
      post('Dark mode', 'It would be great to have a dark mode, my eyes hurt at night.'),
    ],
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
    // The same with no title to check against: only the body speaks.
    [
      'Simplified Chinese, with no title',
      post('', '请为仪表板添加深色模式。我晚上工作时眼睛很疼，屏幕太亮了。'.repeat(4)),
    ],
    [
      'Traditional Chinese, with no title',
      post('', '請為儀表板新增深色模式。我晚上工作時眼睛很痛，螢幕太亮了。'.repeat(4)),
    ],
    [
      'Portuguese, with no title',
      post(
        '',
        'Seria ótimo ter um modo escuro no portal, porque à noite a tela fica muito clara e os meus olhos doem bastante.'
      ),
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
    [
      'Welsh, with no title',
      post(
        '',
        'Byddai’n wych cael modd tywyll ar y porth, oherwydd mae’r sgrin yn llachar iawn gyda’r nos ac mae fy llygaid yn brifo. '.repeat(
          2
        )
      ),
    ],
    // Close languages it cannot tell apart clearly enough.
    [
      'Russian, close to Ukrainian',
      post('Тёмная тема', 'Было бы здорово иметь тёмную тему, вечером болят глаза.'),
    ],
    // The detector has no Bosnian, and reads Serbian only in Cyrillic, so
    // both come back as Croatian: Croatian is never trusted.
    [
      'Croatian',
      post(
        'Obavijesti stižu dvaput',
        'Od zadnjeg ažuriranja svaku obavijest dobivamo dvaput e-poštom. Cijeli tim je iznerviran i nitko ne zna zašto se to događa.'
      ),
    ],
  ])('is not sure of %s', async (_, input) => {
    expect(await detectPostLanguage(input)).toBeNull()
  })

  describe('Bosnian and Serbian in Latin script', () => {
    const bosnian = [
      [
        'Dodajte tamni režim',
        'Molim vas da dodate tamni režim u aplikaciju. Radimo noću i bijeli ekran nam jako zamara oči.',
      ],
      [
        'Obavještenja stižu dvaput',
        'Od posljednjeg ažuriranja svako obavještenje dobijamo dvaput putem e-maila. Cijeli tim je nervozan i niko ne zna zašto se to dešava.',
      ],
      [
        'Zaboravljena šifra',
        'Link za promjenu šifre ne radi. Uvijek piše da je istekao, iako sam ga kliknuo samo jednom, a pokušao sam i iz drugog preglednika.',
      ],
    ] as const
    const serbian = [
      [
        'Dodajte tamni režim',
        'Molim vas da dodate tamni režim u aplikaciju. Radimo noću i beli ekran nam jako zamara oči.',
      ],
      [
        'Obaveštenja stižu dvaput',
        'Od poslednjeg ažuriranja svako obaveštenje dobijamo dvaput putem mejla. Ceo tim je nervozan i niko ne zna zašto se to dešava.',
      ],
      [
        'Zaboravljena lozinka',
        'Link za promenu lozinke ne radi. Uvek piše da je istekao, iako sam ga kliknuo samo jednom, a pokušao sam i iz drugog pregledača.',
      ],
    ] as const
    const cases = [
      ...bosnian.map(([title, body]) => ['Bosnian', title, body] as const),
      ...serbian.map(([title, body]) => ['Latin-script Serbian', title, body] as const),
    ]

    it.each(cases)('%s is never named Croatian, with its title: %s', async (_, title, body) => {
      expect(await detectPostLanguage(post(title, body))).not.toBe('hr')
    })

    it.each(cases)('%s is never named Croatian, with no title: %s', async (_, _title, body) => {
      expect(await detectPostLanguage(post('', `${body} ${body}`))).not.toBe('hr')
    })
  })

  describe('the title and the body must agree', () => {
    // English material that fills a report's whole body under a short title.
    const englishBodies = [
      "Access to fetch at 'https://api.example.com/v1/posts' from origin 'https://app.example.com' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.",
      'Acme Chat, Brightdesk Meetings, Northfield Sheets, Ridgeway CRM, Lakeside Mail, Harbor Desk and Riverstone Wiki',
      'Save changes and close\nYou do not have permission to perform this action\nAsk your workspace administrator for access',
      "thread 'main' panicked at src/main.rs:5:10:\ncalled `Option::unwrap()` on a `None` value\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace",
      'panic: runtime error: index out of range [3] with length 3\n\ngoroutine 1 [running]:\nmain.main()\n\t/app/main.go:12 +0x1d\nexit status 2',
      '$ acme compose up -d\nError response from daemon: driver failed programming external connectivity on endpoint web',
      'It looks like something went wrong on our end. We are already working on fixing it, so please check back in a few minutes.',
    ]
    const titles: Array<[string, string]> = [
      ['de', 'Export bricht ab'],
      ['cs', 'Export padá'],
      ['ru', 'Экспорт падает'],
      ['ja', 'エクスポートが止まる'],
      ['ko', '내보내기가 멈춤'],
      ['ar', 'التصدير يتوقف'],
    ]

    it.each(
      titles.flatMap(([language, title]) =>
        englishBodies.map((body, i) => [`${language}, body ${i + 1}`, post(title, body)] as const)
      )
    )('%s: a title in another language over English is left to the model', async (_, input) => {
      expect(await detectPostLanguage(input)).toBeNull()
    })

    it.each([
      // Scored as English, though these are not English words.
      'Export nefunguje',
      'Problem z exportem',
      'Push notifications kaputt',
      // English words joined by a short word that is not English.
      'Export z Board',
      'Export na Votes',
      'Export i Board',
      // English words, but the detector barely prefers English.
      'Export do Roadmap',
    ])('an English body under "%s" is left to the model', async (title) => {
      expect(await detectPostLanguage(post(title, englishBodies[6]))).toBeNull()
    })

    it.each(['Export to CSV', "Don't reset the filters", 'I can’t log in with SSO'])(
      'an English title made of English words agrees: %s',
      async (title) => {
        expect(await detectPostLanguage(post(title, englishBodies[6]))).toBe('en')
      }
    )

    it('a title the detector is unsure of does not agree, even in the body’s language', async () => {
      const latvian = post(
        'Tumšais režīms',
        'Būtu lieliski, ja portālā būtu tumšais režīms, jo vakarā ekrāns ir ļoti spilgts un man sāp acis.'
      )
      expect(await detectPostLanguage(latvian)).toBeNull()
      expect(await detectPostLanguage(post('', `${latvian.content} ${latvian.content}`))).toBe('lv')
    })

    it('a title that is all code does not agree', async () => {
      expect(await detectPostLanguage(post('Error: timeout', englishBodies[6]))).toBeNull()
    })

    it('an English post quoting Arabic is never named Arabic', async () => {
      const quoting =
        'When the title is in Arabic, like "التصدير لا يعمل بشكل صحيح", the vote button overlaps the text on mobile.'
      expect([null, 'en']).toContain(await detectPostLanguage(post('RTL layout broken', quoting)))
      expect([null, 'en']).toContain(await detectPostLanguage(post('', quoting)))
    })

    describe('with no title', () => {
      const prose =
        'Es wäre wirklich schön, wenn das Portal einen dunklen Modus hätte, denn abends ist der Bildschirm sehr hell und mir tun die Augen weh.'

      it('a body barely closer to one language than to a close one is left to the model', async () => {
        const norwegian =
          'Det hadde vært fint med en mørk modus på portalen, for skjermen er veldig lys om kvelden, og det gjør vondt i øynene.'
        expect(await detectPostLanguage(post('', `${norwegian} ${norwegian}`))).toBeNull()
      })

      it('a short body is left to the model', async () => {
        expect(
          await detectPostLanguage(
            post('', 'Bitte einen Dunkelmodus, abends tun mir die Augen weh.')
          )
        ).toBeNull()
      })

      it('a line long enough to judge that reads as another language makes it mixed', async () => {
        const quoted = `${prose}\nSomething went wrong. Please try again later or contact support if the problem persists.`
        expect(await detectPostLanguage(post('', quoted))).toBeNull()
      })

      it.each([
        ['a quoted reply', `${prose}\n> Thanks for reaching out, we will get back to you soon.`],
        ['inline code', `${prose} Siehe \`export.csv\`.`],
        ['a code block', `${prose}\n\`\`\`\nexport --all\n\`\`\``],
        ['a log line', `${prose}\nError: export failed`],
      ])('a body with %s pasted in is left to the model', async (_, content) => {
        expect(await detectPostLanguage(post('', content))).toBeNull()
      })
    })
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
          'Ik krijg steeds `Error: invalid_grant: The provided authorization grant is invalid, expired, revoked` bij het inloggen via de SSO van ons bedrijf.'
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

describe('the English words a title is checked against', () => {
  // Common words of the product's other languages, as they turn up in titles
  // ("Push notifications kaputt", "Export nefunguje"). The list is derived
  // from the product's English text, so a new message that quotes foreign
  // words would quietly let such titles read as English. This fails first.
  const FOREIGN_WORDS = [
    'kaputt',
    'nefunguje',
    'laden',
    'problema',
    'fehler',
    'langsam',
    'nicht',
    'funktioniert',
    'niet',
    'werkt',
    'ikke',
    'inte',
    'toimi',
    'pas',
    'ne',
    'nie',
    'och',
    'und',
  ]

  it.each(FOREIGN_WORDS)('does not count %s as English', async (word) => {
    const englishWords = await loadEnglishWords()
    expect(englishWords.has(word)).toBe(false)
    expect(isEnglishWord(word, englishWords)).toBe(false)
  })

  it('counts the product’s own English words', async () => {
    const englishWords = await loadEnglishWords()
    for (const word of ['notifications', 'Export', 'the', 'I']) {
      expect(isEnglishWord(word, englishWords)).toBe(true)
    }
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
