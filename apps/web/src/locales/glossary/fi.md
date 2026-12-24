# Finnish (fi) conventions

Read with `fi.json` (fixed terms) and `docs/translating.md`. Write natural Finnish as a
Finnish product team would, not English word order.

## Register and address

- Address the reader as **sinä**, as Finnish software usually does. Never
  "te" in the polite plural, never a capitalised "Sinä". Prefer possessive suffixes over
  "sinun": "Profiilisi", not "Sinun profiilisi".
- The team speaks as **me**: "Vastaamme pian".
- Friendly and plain, not stiff. Avoid officialese ("suoritetaan", "kyseinen", "toimenpide").
- Buttons and menu items are imperative singular verbs: "Tallenna", "Peruuta", "Poista tagi",
  "Kutsu tiimiläisiä". Titles and headings are nouns or noun phrases: "Asetukset", "Uusi julkaisu".
- Passive voice is fine for system states and progress: "Tallennetaan…", "Muutokset tallennettu".
- Short UI labels stay short. Drop words before adding them; one-word English stays one or two words.

## Capitalisation

- Sentence case everywhere: only the first word and proper nouns get a capital.
  "Tallenna muutokset", "Suunniteltu huoltokatko".
- Months, weekdays and language names are lowercase: "joulukuu", "maanantai", "suomi", "englanti".
- Product and brand names keep their own form: Quackback, Quackback AI, Copilot, Messenger,
  Slack, GitHub, HubSpot.

## Punctuation and spacing

- Quotation marks: **”…”** (the same right double quote on both sides). Nested: **’…’**.
  Keep the English straight quotes only where they are code.
- No em or en dashes. Use a comma, a colon or a new sentence. For a range write "1-5" with a
  hyphen, or restructure ("1:stä 5:een").
- Ellipsis is the single character "…" with no space before it: "Ladataan…", "Hae…".
- Colon after a label with no space before it: "Taulu:", "Tila: {status}".
- Percent has a space: "{pct} %". Use a non-breaking space where the catalogue allows.
- No full stop after button labels, menu items, headings or one-line labels. Full sentences end
  with a full stop.
- Exclamation marks sparingly; Finnish UI is calm.

## Dates, numbers and times

- Dates and numbers are formatted by the code ({date}, {count, number}); do not rewrite them.
  When you write one in text: "3.12.2026" or "3. joulukuuta 2026"; times "14.30"; 24-hour clock.
- Decimal comma, space as thousands separator: "1 234,5".
- Durations: "5 min", "2 h", "3 pv" in tight labels; spelled out in sentences.

## Placeholders and inflection (most important)

- Finnish inflects nouns, but a placeholder ({name}, {title}, {board}) cannot take a case ending.
  Never write "{name}n", "{board}ssa" or "{name}:lle". Restructure so the placeholder stays in the
  nominative, usually with an apposition noun that carries the ending:
  - "Remove {name}" = "Poista {name}" (object in the nominative is fine after an imperative).
  - "Assigned to {name}" = "Käsittelijä: {name}".
  - "{actor} commented on {title}" = "{actor} kommentoi julkaisua {title}".
  - "Posted in {board}" = "Julkaistu taulussa {board}".
- Placeholders that hold numbers may take a colon ending if unavoidable ("{count}:llä"); avoid it.
- Keep every placeholder name, `<tag>` and plural/select structure exactly as in English. Words
  inside `<b>…</b>` may move to wherever Finnish word order puts them.
- "{actor} did X" activity lines use past tense: "{actor} yhdisti julkaisun".

## Plurals

- Finnish needs **one** and **other**. Keep `=0` or other exact cases if English has them.
- After a number Finnish uses the **partitive singular**, not a plural:
  `{count, plural, one {# keskustelu} other {# keskustelua}}`,
  `{n, plural, one {# ääni} other {# ääntä}}`. The verb agrees in singular: "# julkaisua odottaa".
- Select branches: translate each branch; keep `other`.

## Words that stay in English

- Quackback, Quackback AI, Copilot, Messenger, widget, webhook, SLA, CSAT, API, URL, CSV, JSON,
  PDF, SSO, OAuth, DNS records (SPF, DKIM, DMARC), npm, HTML, Markdown, all third-party product names.
- Everything in code: placeholder names, keys, URLs, HTML, CSS, CLI commands, header names, example
  code. Example email addresses may be localised: "nimi@esimerkki.fi".
- "AI" becomes "tekoäly" except in "Quackback AI".
- Loan words in common Finnish use are fine and inflect normally: tagi, liidi, banneri, widgetin.
  Hyphenate compounds with an abbreviation or foreign word: "API-avain", "CSV-tiedosto", "webhook-URL".

## Consistency

- Use the glossary term every time, in every area (admin, portal, widget, emails, help center).
  If a glossary term reads badly in one place, keep the term and rephrase the sentence around it.
- Names that a workspace wrote (boards, statuses, roles) are never in the catalogue.
