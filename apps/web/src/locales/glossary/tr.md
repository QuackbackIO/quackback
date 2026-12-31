# Turkish (tr) conventions

Read with `tr.json`. The glossary wins for product terms; this file wins for everything else.

## Register and form of address

- Address the reader as **siz**, as Turkish software usually does. Warm and plain, never stiff or bureaucratic.
- **Buttons, menu items, links:** bare imperative: `Kaydet`, `Sil`, `Yanıtla`, `Giriş yap`.
- **Instructions and descriptions in sentences:** the -in/-ın imperative: `Değişikliklerinizi kaydedin.`, `Widget'ı sitenize ekleyin.`
- Possessives with siz: `hesabınız`, `ekibiniz`. Do not use sen forms (`hesabın`, `kaydet.` in a sentence).
- `Lütfen` only where English says "please" or a request feels abrupt without it. Avoid `Sayın`, `rica ederiz` and other formal letter phrasing, also in emails.
- Confirmation titles as a question with a separate `mi`: `Bu gönderi silinsin mi?`, `Konuşma kapatılsın mı?`
- Status and toast messages in the past passive or plain past: `Kaydedildi`, `Gönderi silindi`, `Kaydedilemedi. Tekrar deneyin.`
- Empty states: `Henüz gönderi yok`, `Sonuç bulunamadı`.

## Capitalisation

- **Sentence case** for everything: titles, labels, buttons, tabs, menu items. Only the first word and proper nouns get a capital: `Yeni gönderi`, `Ekip arkadaşı davet et`.
- Module names shown as names in navigation start with a capital like any label (`Gelen kutusu`, `Yardım merkezi`, `Yenilikler`); in running text they are lower case (`gelen kutunuzda`), except `Yenilikler`, `Messenger`, `Copilot`, `Quackback AI`.
- Turkish dotted and dotless i: `i/İ`, `ı/I`. Write `İptal`, `İleri`, `İş akışı`, never `Iptal`. Never write a string in ALL CAPS.
- Day and month names are lower case in running text (`pazartesi`, `aralıkta`), capitalised only inside a full date (`3 Aralık 2026`).

## Punctuation and spacing

- Quotes: `“…”` (curly double). Use `‘…’` only for a quote inside a quote. Keep `"` only where it is code.
- Apostrophe before a suffix on a proper noun, brand, abbreviation or number: `Quackback'e`, `Slack'te`, `API'ye`, `2026'da`, `SLA'nın`.
- No space before `:`, `?`, `!`, `;`; one space after. Ellipsis is the single character `…`, no space before it: `Yükleniyor…`.
- No em or en dashes. Use a comma, a colon, or a new sentence. Ranges: `09:00-17:00` with a plain hyphen, or `09:00 ile 17:00 arası`.
- Keep the English sentence-ending punctuation pattern: a label without a full stop stays without one; a full sentence ends with one.

## Placeholders and suffixes (most important)

Turkish attaches case suffixes, and vowel harmony depends on the word, so a suffix after a placeholder (`{name}'e`) is wrong half the time.

- **Never** glue a suffix to a placeholder that holds a name or free text. Put a head noun after it and inflect that instead:
  - `{board} panosuna taşındı`, `{workspace} ekibi`, `{name} adlı kişiye atandı`, `{author} tarafından`.
  - Or move the value to the end: `Atanan kişi: {name}`, `Gönderen: {sender}`.
- `{count}`/`#` is safe as a bare number before a noun. A noun after a number stays **singular**: `# gönderi`, `{count} oy`, `3 gün önce` (never `3 gönderiler`).
- Word order differs (verb last). Reorder freely around placeholders, but keep every placeholder, tag and ICU structure exactly.
- Rich-text tags (`<link>…</link>`, `<b>…</b>`) wrap the matching Turkish words; a suffix may sit inside the tag: `<link>ayarlardan</link>`.

## Plurals

- Turkish CLDR plural categories: **one** and **other**. Every `plural` gets both, even when the text is identical:
  `{count, plural, one {# konuşma} other {# konuşma}}`.
- Keep `=0` and other exact branches the English has. Keep `select` branches and `other` exactly.
- `selectordinal`: Turkish uses only `other`, written with a dot: `{n, selectordinal, other {#.}}`.

## Dates, times and numbers in text

- Dates and numbers come from the formatter; do not hard-code formats. When you must write one in text: `3 Aralık 2026`, `3 Ara`, 24-hour time `14:30`.
- Numbers: dot for thousands, comma for decimals: `1.234,5`.
- Percent sign **before** the number: `{pct}%` becomes `%{pct}`; `{pct}% uptime` becomes `%{pct} çalışma süresi`.
- Short units: `sn`, `dk`, `sa`, `gün`, `hafta`, `ay`, `yıl`. Relative: `5 dk önce`, `2 gün sonra`.
- Ordinals with a dot: `1.`, `2. adım`.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger (the chat module), widget, webhook, token, API, SLA, CSAT, SSO, SAML, OIDC, OAuth, URL, DNS, SPF, DKIM, DMARC, CNAME, HTML, CSS, JSON, CSV, Markdown, npm, ID, PDF, spam, bot, heartbeat (monitor type), and every brand or integration name (Slack, Jira, Linear, GitHub, Stripe…). Use an apostrophe before any suffix on them.

Everything else is translated, including "feedback" (`geri bildirim`), "roadmap" (`yol haritası`), "changelog" (`Yenilikler`), "AI" (`yapay zeka`), "email" (`e-posta`), "inbox" (`gelen kutusu`).

## Style

- Translate meaning, not words. If an English sentence is long and nested, split it.
- Short UI labels stay short: prefer `Ertele` over `Konuşmayı ertele` when the context is clear, and drop possessives a button does not need.
- For results, prefer the passive (`Gönderi silindi`) over naming the user (`Gönderiyi sildiniz`). In errors, say what happened, then what to do.
- Use `yapay zeka asistanı` / `asistan` for the AI agent and `temsilci` only for a human support agent. Never `ajan`.
- One term per concept everywhere: check the glossary before every product noun.
