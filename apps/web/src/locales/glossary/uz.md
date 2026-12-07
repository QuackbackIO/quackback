# Uzbek, Latin script (uz) conventions

Read with `uz.json`. The glossary wins for product terms; this file wins for everything else. Write in the current Latin alphabet only, never Cyrillic.

## Letters and apostrophes (most important)

- Write `oʻ` and `gʻ` with **U+02BB** (`ʻ`): `koʻrish`, `oʻchirish`, `yoʻq`, `gʻoya`.
- Write the tutuq belgisi with **U+02BC** (`ʼ`): `maʼlumot`, `eʼlon`, `aʼzo`, `masʼul`, `sunʼiy`.
- **Never** use the ASCII apostrophe `'` in Uzbek words. In ICU MessageFormat `'` is an escape character: next to `{`, `}` or `#` it silently swallows placeholders. Never use `’` or `‘` for these letters either.
- Capital forms: `Oʻ`, `Gʻ` (`Oʻchirish`, `Gʻoya`). `sh`, `ch`, `ng` are plain letter pairs.

## Register and form of address

- Address the reader as **siz**, as Uzbek software does. Friendly and plain, never bureaucratic.
- **Buttons, menu items, tabs, links:** the verbal noun in `-sh/-ish`: `Saqlash`, `Bekor qilish`, `Oʻchirish`, `Javob berish`, `Kirish`.
- **Instructions in sentences:** the polite imperative in `-ng/-ing`: `Oʻzgarishlarni saqlang.`, `Vidjetni saytingizga oʻrnating.`
- Possessives with siz: `hisobingiz`, `jamoangiz`. Never sen forms (`hisobing`, `saqla`).
- `Iltimos` only where English says "please" or a request is abrupt without it. Avoid `Hurmatli`, `marhamat qilib` and letter-style phrasing, also in emails (greet with `Salom, {name}!`).
- Confirmation titles as a question with `-mi` attached: `Bu taklif oʻchirilsinmi?`, `Suhbat yopilsinmi?`
- Status and toast messages in the passive past: `Saqlandi`, `Taklif oʻchirildi`. Failures: `Saqlab boʻlmadi. Qayta urinib koʻring.`
- Empty states: `Hali takliflar yoʻq`, `Hech narsa topilmadi`. Progress: `Yuklanmoqda…`, `Saqlanmoqda…`.

## Capitalisation

- **Sentence case** everywhere: titles, labels, buttons, tabs, menu items. Only the first word and proper nouns get a capital: `Yangi taklif`, `Hamkasbni taklif qilish`.
- Module names shown as labels start with a capital like any label (`Kiruvchi xabarlar`, `Yordam markazi`, `Yangiliklar`); in running text they are lower case (`kiruvchi xabarlaringizda`), except `Yangiliklar`, `Messenger`, `Copilot`, `Quackback AI`.
- Month and day names are always lower case: `dekabr`, `dushanba`. Never write a string in ALL CAPS.

## Punctuation and spacing

- Quotes: `«…»`. Use `“…”` only for a quote inside a quote. Keep `"` only where it is code.
- No space before `:`, `?`, `!`, `;`; one space after. Ellipsis is the single character `…`: `Yuklanmoqda…`.
- No em or en dashes. Use a comma, a colon, or a new sentence. Ranges: plain hyphen `09:00-17:00`, or `09:00 dan 17:00 gacha`.
- The hyphen in ordinals and dates is required and is a plain hyphen: `2-qadam`, `3-dekabr`, `2026-yil`.
- Keep the English pattern of end punctuation: a label without a full stop stays without one; a full sentence ends with one.

## Placeholders and suffixes

Uzbek suffixes are mostly fixed (`-ni`, `-ning`, `-da`, `-dan`, `-lar`), but `-ga` becomes `-ka` / `-qa` after k, g, q, gʻ, and a name or free text can end in anything.

- Do not glue a suffix to a placeholder that holds a name or free text. Put a head noun after it and inflect that: `{board} rukniga koʻchirildi`, `{workspace} ish maydoni`, `{name} ismli foydalanuvchiga tayinlandi`, `{author} tomonidan`.
- Or move the value to the end after a colon: `Ijrochi: {name}`, `Joʻnatuvchi: {sender}`.
- Word order is verb last. Reorder freely around placeholders, but keep every placeholder, tag and ICU structure exactly.
- Rich-text tags (`<link>…</link>`, `<b>…</b>`) wrap the matching Uzbek words; a suffix may sit inside the tag: `<link>sozlamalarda</link>`.

## Plurals and counts

- Uzbek CLDR plural categories: **one** and **other**. Every `plural` gets both, even when the text is the same: `{count, plural, one {# ta suhbat} other {# ta suhbat}}`.
- A noun after a number stays **singular**: `# ta xabar`, never `# ta xabarlar`.
- Use the counter `ta` with countable things (`3 ta taklif`, `{count} ta ovoz`). No `ta` with units of time, money or percent: `5 daqiqa`, `3 kun`, `{pct}%`.
- Keep `=0` and other exact branches the English has. Keep `select` branches and `other` exactly.
- `selectordinal`: Uzbek uses only `other`, with a hyphen: `{n, selectordinal, other {#-}}`.

## Dates, times and numbers in text

- Dates and numbers come from the formatter; do not hard-code formats. When you must write one in text: `3-dekabr, 2026-yil`, short `3-dek.`, 24-hour time `14:30`.
- Months: yanvar, fevral, mart, aprel, may, iyun, iyul, avgust, sentabr, oktabr, noyabr, dekabr. Days: dushanba, seshanba, chorshanba, payshanba, juma, shanba, yakshanba.
- Numbers: space for thousands, comma for decimals: `1 234,5`. Percent after the number: `{pct}%`.
- Short units: `son.`, `daq.`, `soat`, `kun`, `hafta`, `oy`, `yil`. Relative: `5 daqiqa oldin`, `2 kundan keyin`, `hozirgina`.

## Words that stay in English

Quackback, Quackback AI, AI, Copilot, Messenger (the chat module), webhook, token, API, SLA, CSAT, SSO, SAML, OIDC, OAuth, URL, DNS, SPF, DKIM, DMARC, CNAME, HTML, CSS, JSON, CSV, Markdown, npm, ID, PDF, heartbeat (monitor type), and every brand or integration name (Slack, Jira, Linear, GitHub, Stripe…). Suffixes attach directly with no apostrophe: `Slackga`, `APIdan`, `Quackbackda`.

Everything else is translated, including "feedback" (`fikr-mulohaza`), "post" (`taklif`), "roadmap" (`yoʻl xaritasi`), "changelog" (`Yangiliklar`), "widget" (`vidjet`), "email" (`elektron pochta`; one email = `xat`), "inbox" (`kiruvchi xabarlar`), "ticket" (`murojaat`).

## Style

- Translate meaning, not words. If an English sentence is long and nested, split it.
- Short UI labels stay short: `Kechiktirish`, not `Suhbatni kechiktirish`, when context is clear; drop possessives a button does not need.
- For results, prefer the passive (`Taklif oʻchirildi`) over naming the user. In errors, say what happened, then what to do.
- `yordamchi` / `AI yordamchi` is the AI agent; `operator` is only a human support agent. Never `agent`.
- `taklif` is a feedback post and `taklifnoma` is an invitation; `tavsiya` is an AI suggestion. Keep them apart.
- Prefer native Uzbek words over Russian loans when both are common (`sozlamalar`, not `nastroykalar`; `havola`, not `ssilka`).
- One term per concept everywhere: check the glossary before every product noun.
