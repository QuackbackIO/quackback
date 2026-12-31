/**
 * Posts in many languages with English material pasted in, English posts
 * that quote other languages, and close language pairs. Used to check that
 * the local detector never names a wrong language: a miss is fine, since the
 * model then reads the post, but a wrong answer hides a translation.
 */

/** A short report title and its one sentence of prose, ending in a colon. */
export const REPORTS: Record<string, [string, string]> = {
  de: [
    'Export bricht ab',
    'Seit gestern bricht der Export jedes Mal ab, sobald ich mehr als hundert Einträge auswähle:',
  ],
  fr: [
    'L’export plante',
    'Depuis hier, l’export s’arrête à chaque fois que je sélectionne plus de cent entrées:',
  ],
  es: [
    'La exportación falla',
    'Desde ayer la exportación se detiene cada vez que selecciono más de cien entradas:',
  ],
  it: [
    "L'esportazione si blocca",
    "Da ieri l'esportazione si interrompe ogni volta che seleziono più di cento voci:",
  ],
  nl: [
    'Export loopt vast',
    'Sinds gisteren stopt de export elke keer als ik meer dan honderd items selecteer:',
  ],
  pl: [
    'Eksport się zawiesza',
    'Od wczoraj eksport przerywa się za każdym razem, gdy zaznaczam więcej niż sto wpisów:',
  ],
  sv: [
    'Exporten kraschar',
    'Sedan i går avbryts exporten varje gång jag markerar fler än hundra poster:',
  ],
  da: [
    'Eksporten går ned',
    'Siden i går stopper eksporten hver gang jeg vælger mere end hundrede poster:',
  ],
  nb: [
    'Eksporten krasjer',
    'Siden i går stopper eksporten hver gang jeg velger mer enn hundre oppføringer:',
  ],
  fi: [
    'Vienti kaatuu',
    'Eilisestä lähtien vienti keskeytyy aina, kun valitsen yli sata merkintää:',
  ],
  cs: ['Export padá', 'Od včerejška se export pokaždé přeruší, když vyberu více než sto položek:'],
  sk: ['Export padá', 'Od včera sa export zakaždým preruší, keď vyberiem viac ako sto položiek:'],
  tr: [
    'Dışa aktarma çöküyor',
    'Dünden beri yüzden fazla kayıt seçtiğimde dışa aktarma her seferinde yarıda kesiliyor:',
  ],
  ru: [
    'Экспорт падает',
    'Со вчерашнего дня экспорт каждый раз обрывается, когда я выбираю больше ста записей:',
  ],
  uk: [
    'Експорт падає',
    'Від учора експорт щоразу переривається, коли я вибираю понад сто записів:',
  ],
  ja: [
    'エクスポートが止まる',
    '昨日から、百件以上の項目を選択するとエクスポートが毎回途中で止まってしまいます：',
  ],
  ko: ['내보내기가 멈춤', '어제부터 항목을 백 개 넘게 선택하면 내보내기가 매번 중간에 멈춥니다:'],
  ar: ['التصدير يتوقف', 'منذ الأمس يتوقف التصدير في كل مرة أختار فيها أكثر من مئة عنصر:'],
  he: ['הייצוא קורס', 'מאתמול הייצוא נעצר בכל פעם שאני בוחר יותר ממאה פריטים:'],
  hu: [
    'Az exportálás leáll',
    'Tegnap óta az exportálás minden alkalommal megszakad, amikor száznál több bejegyzést jelölök ki:',
  ],
  ro: [
    'Exportul se blochează',
    'De ieri, exportul se oprește de fiecare dată când selectez mai mult de o sută de intrări:',
  ],
  vi: [
    'Xuất dữ liệu bị lỗi',
    'Từ hôm qua, mỗi khi tôi chọn hơn một trăm mục thì việc xuất dữ liệu lại bị dừng giữa chừng:',
  ],
  el: [
    'Η εξαγωγή κολλάει',
    'Από χθες η εξαγωγή διακόπτεται κάθε φορά που επιλέγω περισσότερες από εκατό εγγραφές:',
  ],
  ca: [
    "L'exportació falla",
    "Des d'ahir l'exportació s'atura cada vegada que selecciono més de cent entrades:",
  ],
  hr: ['Izvoz se ruši', 'Od jučer se izvoz prekida svaki put kada odaberem više od sto stavki:'],
}

/** English material commonly pasted into a report. */
export const PASTES: Record<string, string> = {
  pyTraceback:
    'Traceback (most recent call last):\n  File "/srv/app/export.py", line 42, in run\n    rows = fetch_rows(board)\nKeyError: \'board_id\'',
  javaCausedBy:
    'java.lang.IllegalStateException: Export queue is full\n\tat com.acme.export.Queue.offer(Queue.java:77)\nCaused by: java.util.concurrent.RejectedExecutionException: Task rejected from the pool',
  goPanic:
    'panic: runtime error: index out of range [3] with length 3\n\ngoroutine 1 [running]:\nmain.main()\n\t/app/main.go:12 +0x1d\nexit status 2',
  httpResponse:
    'HTTP/1.1 502 Bad Gateway\nServer: edge-proxy/1.25.3\nContent-Type: text/html; charset=utf-8\nConnection: keep-alive',
  dialogText:
    'It looks like something went wrong on our end. We are already working on fixing it, so please check back in a few minutes.',
  uiStrings:
    'Save changes and close\nYou do not have permission to perform this action\nAsk your workspace administrator for access',
  shell:
    '$ acme compose up -d\nError response from daemon: driver failed programming external connectivity on endpoint quackback-web',
  sqlError:
    'ERROR:  duplicate key value violates unique constraint "posts_pkey"\nDETAIL:  Key (id)=(42) already exists.',
  cors: "Access to fetch at 'https://api.example.com/v1/posts' from origin 'https://app.example.com' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.",
  emailQuote:
    '> Thanks for reaching out! Your request has been received and our support team will get back to you within two business days.',
  productNames:
    'Acme Chat, Brightdesk Meetings, Northfield Sheets, Ridgeway CRM, Lakeside Mail, Harbor Desk, Pinecrest Tracker, Maple Notes, Riverstone Wiki and Acme Boards',
  rustPanic:
    "thread 'main' panicked at src/main.rs:5:10:\ncalled `Option::unwrap()` on a `None` value\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace",
  marketingQuote:
    'Customers can vote on ideas, follow updates and see what is planned next on a public roadmap that is always up to date.',
  fencedTs:
    '```ts\nconst posts = await client.posts.list({ board: "bugs", limit: 500 })\nconsole.log(posts.length)\n```',
  githubIssueLike:
    'Steps to reproduce:\n1. Open the board\n2. Select all posts\n3. Click Export\nExpected: a CSV file is downloaded\nActual: nothing happens and the spinner keeps spinning',
}

/** A sentence of native prose with English interface labels and product names inside it. */
export const INLINE_ENGLISH: Record<string, string> = {
  de: 'Wenn ich in den Einstellungen auf „Save changes" klicke und danach „Export to CSV" wähle, passiert gar nichts, auch nicht mit Acme Chat oder Acme Sheets.',
  fr: 'Quand je clique sur « Save changes » puis sur « Export to CSV » dans les réglages, rien ne se passe, ni avec Acme Chat ni avec Acme Sheets.',
  es: 'Cuando hago clic en "Save changes" y después en "Export to CSV" en los ajustes, no pasa nada, ni con Acme Chat ni con Acme Sheets.',
  nl: 'Als ik in de instellingen op "Save changes" klik en daarna "Export to CSV" kies, gebeurt er helemaal niets, ook niet met Acme Chat of Acme Sheets.',
  pl: 'Kiedy w ustawieniach klikam „Save changes", a potem „Export to CSV", nic się nie dzieje, ani ze Acme Chat, ani z Acme Sheets.',
  sv: 'När jag klickar på "Save changes" och sedan väljer "Export to CSV" i inställningarna händer ingenting, varken med Acme Chat eller Acme Sheets.',
  it: 'Quando nelle impostazioni clicco su "Save changes" e poi su "Export to CSV" non succede niente, né con Acme Chat né con Acme Sheets.',
  tr: 'Ayarlarda "Save changes" düğmesine basıp ardından "Export to CSV" seçtiğimde hiçbir şey olmuyor, ne Acme Chat ile ne de Acme Sheets ile.',
  ru: 'Когда я нажимаю «Save changes», а потом выбираю «Export to CSV» в настройках, ничего не происходит, ни со Acme Chat, ни с Acme Sheets.',
  ja: '設定で「Save changes」を押してから「Export to CSV」を選んでも何も起きません。Acme ChatでもAcme Sheetsでも同じです。',
}

/** English posts quoting another language: English or nothing. */
export const ENGLISH_QUOTING: Array<[string, string, string]> = [
  [
    'de-quote',
    'Export fails for German users',
    'Our German customers see this message when they export: „Die Datei konnte nicht gespeichert werden. Bitte versuchen Sie es später erneut.“ It only happens with the German locale.',
  ],
  [
    'fr-quote',
    'French date picker is wrong',
    'In French the picker shows “Sélectionnez une date de début et une date de fin pour continuer” but the dates are still in US order.',
  ],
  [
    'es-customer',
    'Customer feedback from Madrid',
    'A customer wrote: "Me encanta la aplicación, pero necesito poder exportar todos los comentarios a la vez." Can we support bulk export?',
  ],
  [
    'ja-file',
    'Japanese file names break upload',
    'Uploading a file called 会議の議事録_最終版.pdf fails with a generic error, while English file names work.',
  ],
  [
    'ru-log',
    'Crash on Russian locale',
    'With the Russian locale the app logs "Ошибка: не удалось загрузить данные" and then the page goes blank. Switching to English fixes it.',
  ],
  [
    'nl-address',
    'Address field too short',
    'Our Dutch office address is Keizersgracht 123, 1015 CJ Amsterdam, and the second line "t.a.v. de financiële administratie" gets cut off.',
  ],
  [
    'mixed-names',
    'Integrations wishlist',
    'We would love integrations with Kornblume, Lindenhof, Feldhase and Wiesental, since most of our customers in München and Zürich use them.',
  ],
  ['short', 'Dark mode', 'Please add a dark mode for the portal, it is very bright at night.'],
  [
    'pl-quote',
    'Polish plural forms',
    'The counter says "5 komentarzy" correctly but "2 komentarzy" should be "2 komentarze" in Polish. Please fix the plural rules.',
  ],
  [
    'ar-quote',
    'RTL layout broken',
    'When the title is in Arabic, like "التصدير لا يعمل بشكل صحيح", the vote button overlaps the text on mobile.',
  ],
]

/** Prose only, in languages close to each other. */
export const CLOSE_PAIRS: Array<[string, string, string]> = [
  [
    'da',
    'Mørk tilstand',
    'Det ville være dejligt med en mørk tilstand på portalen, for skærmen er meget lys om aftenen, og det gør ondt i øjnene.',
  ],
  [
    'nb',
    'Mørk modus',
    'Det hadde vært fint med en mørk modus på portalen, for skjermen er veldig lys om kvelden, og det gjør vondt i øynene.',
  ],
  [
    'sv',
    'Mörkt läge',
    'Det vore skönt med ett mörkt läge i portalen, eftersom skärmen är väldigt ljus på kvällen och det gör ont i ögonen.',
  ],
  [
    'cs',
    'Tmavý režim',
    'Bylo by skvělé mít na portálu tmavý režim, protože obrazovka je večer velmi jasná a bolí mě z toho oči.',
  ],
  [
    'sk',
    'Tmavý režim',
    'Bolo by skvelé mať na portáli tmavý režim, pretože obrazovka je večer veľmi jasná a bolia ma z toho oči.',
  ],
  [
    'hr',
    'Tamni način rada',
    'Bilo bi odlično imati tamni način rada na portalu, jer je zaslon navečer jako svijetao i bole me oči.',
  ],
  [
    'sl',
    'Temni način',
    'Bilo bi super imeti temni način na portalu, ker je zaslon zvečer zelo svetel in me bolijo oči.',
  ],
  [
    'es',
    'Modo oscuro',
    'Sería genial tener un modo oscuro en el portal, porque la pantalla es muy brillante por la noche y me duelen los ojos.',
  ],
  [
    'ca',
    'Mode fosc',
    'Seria genial tenir un mode fosc al portal, perquè la pantalla és molt brillant a la nit i em fan mal els ulls.',
  ],
  [
    'uk',
    'Темна тема',
    'Було б чудово мати темну тему на порталі, бо ввечері екран дуже яскравий і в мене болять очі.',
  ],
  [
    'ru',
    'Тёмная тема',
    'Было бы здорово иметь тёмную тему на портале, потому что вечером экран очень яркий и у меня болят глаза.',
  ],
  [
    'bg',
    'Тъмен режим',
    'Би било чудесно да има тъмен режим на портала, защото вечер екранът е много ярък и ме болят очите.',
  ],
  [
    'ro',
    'Mod întunecat',
    'Ar fi minunat să existe un mod întunecat pe portal, pentru că seara ecranul este foarte luminos și mă dor ochii.',
  ],
  [
    'it',
    'Modalità scura',
    'Sarebbe bello avere una modalità scura nel portale, perché la sera lo schermo è molto luminoso e mi fanno male gli occhi.',
  ],
  [
    'lv',
    'Tumšais režīms',
    'Būtu lieliski, ja portālā būtu tumšais režīms, jo vakarā ekrāns ir ļoti spilgts un man sāp acis.',
  ],
  [
    'lt',
    'Tamsus režimas',
    'Būtų puiku turėti tamsų režimą portale, nes vakare ekranas labai ryškus ir man skauda akis.',
  ],
]
