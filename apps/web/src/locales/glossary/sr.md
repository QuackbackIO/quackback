# Serbian, Cyrillic (sr) conventions

Read with `sr.json`. Glossary terms win over your own preference. Ekavian standard (време, место, решено), Cyrillic script only.

## Register: "ви"

- Address the reader with polite **ви**, written lowercase in UI text ("ваш радни простор", "Изаберите таблу"). Never "ти", never capital "Ви".
- Buttons and menu commands: short imperative, as Serbian software does: "Сачувај", "Обриши", "Позови колегу", "Пријави се". Sentences, hints and errors use the ви form: "Покушајте поново.", "Унесите имејл адресу."
- Headings, tabs and field labels: nouns. "Подешавања", "Имејл обавештења".
- Errors: "Није могуће сачувати приказ." or "Чување приказа није успело." Then "Покушајте поново." when the English says try again.
- Friendly and plain. No "Поштовани корисниче", no exclamation marks unless the English has one.

## Gender

- The reader's gender is unknown. The ви form takes plural participles, which are neutral: "Пријављени сте", "Добро дошли". Use them.
- A placeholder person (`{actor}`, `{name}`) also has unknown gender. Never write "је додао(ла)" or "додао/ла". Use a colon line ("{actor}: коментар је додат"), a passive ("Коментар је додат"), or a noun that carries the gender ("Колега {actor} је додао коментар"; the verb agrees with "колега").

## Cases and placeholders

- Serbian declines nouns; a placeholder cannot decline. Put a glossary noun before it and decline the noun: "на табли {board}", "у колекцији {collection}", "статус {status}", "за компанију {company}". Never add a case ending to a placeholder.
- Latin brand names and acronyms are not declined either; lead with a Cyrillic noun ("преко сервиса Slack", "у пакету Pro") or use the nominative. No hyphenated endings ("Slack-у").
- Placeholder names, `<tags>`, `#` and ICU keywords (`plural`, `select`, `one`, `few`, `other`) stay in Latin. Cyrillic а, е, о, р, с, х, ј look like Latin letters: one inside `{count}` or `<link>` breaks the message. Type them on a Latin layout.

## Capitalisation

- Sentence case, like the English: "Нова табла", "Радно време". Only the first word and proper names get a capital.
- Section names that are names keep their capital where they appear mid-sentence: Новости, Почетна, Messenger, Copilot.
- Months and weekdays are lowercase (понедељак, 3. децембар).

## Punctuation

- Quotes: Serbian „ “ (U+201E opening, U+201C closing): „{postTitle}“. Nested: ’ ’. Never « » and never straight ASCII quotes in text.
- No apostrophes are needed in Serbian. A straight ' is an ICU escape before `{`, `}` or `#`, so never type one.
- Colon, question mark, exclamation mark: no space before. "Статус: отворено".
- No em or en dashes, even though Serbian prose uses them. Use a comma, a colon, parentheses or a new sentence. Ranges: "од 9 до 17 ч".
- Keep ellipsis characters as the English writes them (… or ...). Keep `·` separators.
- Comma before "да", "који", "што" clauses only where Serbian grammar wants it (not before "да" in "желите да").

## Numbers and dates

- Numbers and dates arrive formatted through placeholders; keep the placeholder and its format (`{n, number}`, `{date}`). Do not write digits yourself.
- In text: 1.234,5 (dot for thousands, comma for decimals). Percent with no space: `{pct}%`.
- Dates read "3. децембар 2026." with dots; 24-hour time "14:30".
- Around placeholders: "{date}" alone or "дана {date}", "од {date}", "до {date}", "у {time}". "Renews {date}" = "Обнавља се {date}". "{n} ago" = "пре {n}". "in {n}" = "за {n}".
- Short units only where the English abbreviates: мин, ч, д (дан), нед.

## Plurals

- `Intl.PluralRules('sr')` gives **one, few, other**. Every plural needs all three; keep any `=0` / `=1` the English has. There is no `many` in Serbian.
- `one` = 1, 21, 31, 101 (not 11). `few` = 2-4, 22-24, 32-34 (not 12-14). `other` = 0, 5-20 (so 11-14 too), 25-30.
- Because `one` also matches 21, always write `#`, never "један" or "1", inside the `one` branch.
- Pattern: `{count, plural, one {# разговор} few {# разговора} other {# разговора}}`, `{count, plural, one {# табла} few {# табле} other {# табли}}`, `{count, plural, one {# члан} few {# члана} other {# чланова}}`. The glossary notes give the three forms.
- Adjectives agree in each branch: `one {# архивирана табла} few {# архивиране табле} other {# архивираних табли}`. Verbs too: `one {# предлог чека} few {# предлога чекају} other {# предлога чека}`.

## Words that stay in English (Latin)

Quackback, Quackback AI, Copilot, Messenger, and every brand or provider name (GitHub, Slack, Jira, Linear, HubSpot, Stripe, Google, Microsoft, ntfy, OpenRouter), plan names (Pro, Business).
Acronyms: AI, SSO, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF, 2FA.
Code, keys, URLs, HTTP header names, CLI commands, env variables and `<tags>` stay exactly as written.
Everything else is Cyrillic, including loanwords: имејл, линк, тикет, виџет, вебхук, лид, токен, провајдер, аватар, спам. Never write a Serbian word in Latin script, and never use Russian letters (ы, э, щ, й, ъ, ё).

## Product words, a reminder

A **post** is a "предлог" (not "објава"); a **changelog** entry is an "објава" in "Новости". A **board** is a "табла"; a **dashboard** is a "контролни панел". A **suggestion** is a "препорука". A **teammate** is a "колега"; an AI is an "агент". The **inbox** is the "пријемно сандуче". **AI** stays "AI". Write each term exactly as the glossary does, every time, so the vocabulary test sees one word per product part.

## Length

Short UI labels stay short: drop pronouns and articles ("Нови предлог", not "Ваш нови предлог"). If Serbian runs long, rephrase rather than abbreviate.

## From the glossary

- register: ви (lowercase) in sentences; buttons and menu commands in the short imperative (Сачувај)
- plural_categories: one; few; other
