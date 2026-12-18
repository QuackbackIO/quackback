# Hungarian (hu) conventions

Read with `hu.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Tegezés (informal "te") everywhere**: admin, portal, widget, help center, emails. This matches modern Hungarian consumer and SaaS software and the other Quackback languages (de "du", es "tú", pl "Ty"). Friendly and polite, never stiff or slangy.
- Address the reader through the verb form and leave the pronoun out: "Jelentkezz be a szavazáshoz", not "Te jelentkezz be". Possessives by suffix: "a fiókod", "a munkaterületed".
- Never mix in magázás (Ön, "Kérjük, adja meg").
- Requests use the imperative, softened when it helps: "Próbáld újra.", "Kérjük, próbáld újra később." ("kérjük" is the team speaking, fine with tegezés).
- The product and team speak as "mi" when needed ("Elküldtük a linket").
- Hungarian has no grammatical gender: "ő" for any person, so no "he or she" constructions.

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Bejegyzés létrehozása", never "Bejegyzés Létrehozása". Months, weekdays and language names are lowercase in text ("december", "hétfő", "magyar").
- **Buttons and menu items use the action noun** (the Hungarian software norm): "Mentés", "Mégse", "Törlés", "Szerkesztés", "Bejelentkezés". With an object, use the possessive form: "Bejegyzés törlése", "Címke hozzáadása", "Link másolása".
- Progress states: noun + "…": "Mentés…", "Betöltés…". Or "folyamatban" in a full sentence: "A mentés folyamatban van."
- Done states and toasts: past participle or short sentence: "Mentve", "Másolva", "A bejegyzés törölve.", "Nem sikerült menteni a címkét."
- Empty states: "Még nincsenek bejegyzések", "Nincs találat".
- Questions in confirm dialogs: "Törlöd a bejegyzést?" / "Biztosan törlöd ezt a bejegyzést?"
- Short labels stay short. If Hungarian runs long, drop words, do not abbreviate oddly.

## Placeholders: articles and suffixes (most important Hungarian rule)

The definite article (a / az) and case suffixes (-ban/-ben, -t, -val/-vel) depend on how a word sounds, which a placeholder cannot tell us.

- **Never attach a suffix directly to a placeholder.** Put a fixed noun after it and inflect that noun: "a(z) {workspace} munkaterületen", "{name} nevű címke", "a(z) {board} táblán" (not "{board}-on").
- Placeholders standing alone as subjects or in the nominative are fine: "{actor} egyesítette a bejegyzést".
- Avoid a definite article right before a placeholder by rewording ("{name} beszélgetése" instead of "a {name} beszélgetése"). If it cannot be avoided, write "a(z)".
- Numbers: "{count} nap" is safe; any suffix goes on the noun after the number: "{count} napja", "{count} perc múlva".
- Dates from a placeholder ({date}) usually need a frame: "Elhalasztva eddig: {date}", "Lejárat: {date}", rather than "{date}-ig".

## Plurals

- CLDR categories for Hungarian: **one, other**. Give both, every time.
- After a number the noun stays singular: "5 bejegyzés", "# szavazat". So `one` and `other` are often the same: `{count, plural, one {# bejegyzés} other {# bejegyzés}}`. That is correct, keep both branches.
- Verb agreement after a counted noun is singular too: "3 bejegyzés vár jóváhagyásra".
- Keep `select` structures exactly as in English. `selectordinal` in Hungarian also has **one, other**; write ordinals as number + period ("1.", "2."), so both branches usually read `#.`.

## Punctuation and spacing

- Quotation marks: „így” (opening low „, closing high ”). Nested: »így«. Never "straight" quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "9:00 és 17:00 között", "1 és 5 között".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Keresés…".
- Hyphen before a suffix on abbreviations, numerals-as-figures and foreign words whose spelling differs from pronunciation: "API-kulcs", "SSO-val", "PDF-et", "URL-t", "e-mail-cím". Plain foreign words take the suffix directly: "widgetet", "webhookot", "domaint".
- Compound nouns are written together, as in standard Hungarian: "állapotoldal", "tudásbázis", "jegyállapot". Long or foreign compounds take a hyphen: "MI-ügynök", "Slack-csatorna".

## Dates, times, numbers

- Dates are formatted by the app; when a date is written in text use the Hungarian order: "2026. december 3.", short "dec. 3.", numeric "2026. 12. 03.".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a space: "1 234,5". Percent without a space: "50%".
- Currency as the app formats it; in text "10 USD" or "$10" as the source has it.
- Relative time: "3 napja", "5 perc múlva", "most".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface), and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Technical terms used as-is in Hungarian IT: widget, webhook, domain, API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, Markdown, npm, spam, bot. Code, keys, URLs, example emails' domains, and placeholder names are never translated (translate example names and local parts: "visitor@example.com" → "latogato@example.com").

AI is **MI** in Hungarian text ("MI-ügynök", "MI-válasz"), except in the brand "Quackback AI".

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a category called "General") stay in English inside „” quotes.
