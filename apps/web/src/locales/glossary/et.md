# Estonian (et) conventions

Read with `et.json` (fixed terms) and `docs/translating.md`. Write natural Estonian as an
Estonian product team would (think Bolt, Wise, Pipedrive), not English word order.

## Register and address

- Address the reader as **sina**, lowercase, as modern Estonian software does. Never "teie" or a
  capitalised "Sina". Prefer forms without a pronoun: "Sinu profiil" only when needed, usually
  just "Profiil"; "Salvestasid muudatused" rather than "Sina salvestasid…".
- The team speaks as **meie**: "Vastame peagi".
- Friendly and plain, not bureaucratic. Avoid officialese ("teostama", "antud", "toimub …mine").
- Buttons and menu items are imperative singular verbs: "Salvesta", "Tühista", "Kustuta silt",
  "Kutsu meeskonnaliikmeid". Titles and headings are nouns or noun phrases: "Seaded", "Uus postitus".
- Progress and system states use the -mine noun or a participle: "Salvestamine…",
  "Muudatused salvestatud", "Laadimine…".
- Short UI labels stay short. One English word stays one or two Estonian words.

## Capitalisation

- Sentence case everywhere: only the first word and proper nouns get a capital.
  "Salvesta muudatused", "Plaaniline hooldus".
- Months, weekdays and language names are lowercase: "detsember", "esmaspäev", "eesti", "inglise".
- Product and brand names keep their own form: Quackback, Quackback AI, Copilot, Messenger,
  Slack, GitHub, HubSpot. Inflect foreign names by adding the ending directly when they end in a
  consonant ("Quackbacki", "Slacki", "GitHubis"); use a hyphen after an abbreviation or a name
  that ends in an unpronounced letter ("API-ga", "SSO-d", "CSV-faili").

## Punctuation and spacing

- Quotation marks: **„…“** (low opening, high closing). Keep straight quotes only where they are code.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges: "1-5" with a hyphen.
- Ellipsis is the single character "…" with no space before it: "Laadimine…", "Otsi…".
- Colon after a label, no space before it: "Tahvel:", "Olek: {status}".
- Percent and degree signs follow the number with no space: "{pct}%", "50%".
- Comma before "et", "kui", "mis", "sest", "aga" and every subordinate clause, as Estonian grammar requires.
- No full stop after buttons, menu items, headings or one-line labels. Full sentences end with one.
- Exclamation marks sparingly.

## Dates, numbers and times

- Dates and numbers are formatted by code ({date}, {count, number}); do not rewrite them. When you
  write one in text: "3.12.2026" or "3. detsember 2026"; times "14.30"; 24-hour clock.
- Decimal comma, space as thousands separator: "1 234,5".
- Durations in tight labels: "5 min", "2 h", "3 p"; spelled out in sentences ("3 päeva").
- Ordinal numbers take a full stop: "1. samm".

## Placeholders and inflection (most important)

- Estonian has 14 cases, but a placeholder ({name}, {title}, {board}) cannot take an ending.
  Never write "{name}-le", "{board}is" or "{title}-ga". Keep the placeholder in the nominative and
  let a glossary noun beside it carry the case:
  - "Assigned to {name}" = "Vastutaja: {name}".
  - "{actor} commented on {title}" = "{actor} kommenteeris postitust {title}".
  - "Posted in {board}" = "Postitatud tahvlile {board}".
  - "Sent to {email}" = "Saadetud aadressile {email}".
- A placeholder that holds a number may stand alone before a noun in the partitive ("{count} häält").
- Keep every placeholder name, `<tag>` and plural/select structure exactly. Words inside `<b>…</b>`
  may move to wherever Estonian word order puts them.
- Activity lines ("{actor} did X") use the past tense: "{actor} ühendas postituse".

## Plurals

- Estonian needs **one** and **other** (Intl.PluralRules). Keep `=0` or other exact cases English has.
- After a number use the **partitive singular**, not a plural:
  `{count, plural, one {# vestlus} other {# vestlust}}`, `{n, plural, one {# hääl} other {# häält}}`.
  The verb stays singular after a number: "# postitust ootab".
- Select branches: translate each branch, keep `other`.

## Words that stay in English

- Quackback, Quackback AI, Copilot, Messenger, webhook, AI, SLA, CSAT, API, URL, CSV, JSON, PDF, SSO,
  OAuth, DNS records (SPF, DKIM, DMARC), npm, HTML, Markdown, and all third-party product names.
- Everything in code: placeholder names, keys, URLs, HTML, CSS, CLI commands, header names, example
  code. Example email addresses may be localised: "nimi@naide.ee".
- Use Estonian where an established word exists: e-post (not email), vidin (not widget), silt (not
  tag), manus (not attachment), seaded (not settings).
- Compounds with an abbreviation take a hyphen: "API-võti", "CSV-fail", "AI-agent", "URL-aadress".

## Consistency

- Use the glossary term every time, in every area (admin, portal, widget, emails, help center).
  If a term reads badly in one place, keep the term and rephrase the sentence around it.
- Keep distinct terms distinct: silt (tag) vs märgis (label), vestlus (conversation) vs pöördumine
  (ticket), teema (theme) vs valdkond (topic), tööaeg (office hours) vs saadavus (uptime).
- Names that a workspace wrote (boards, statuses, roles) are never in the catalogue.
