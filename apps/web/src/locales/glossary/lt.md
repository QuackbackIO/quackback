# Lithuanian (lt) conventions

Read with `lt.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **"Jūs" form everywhere** (admin, portal, widget, help center, emails), written lowercase: "jūs", "jūsų", "jums". This is the Lithuanian software norm. Short, plain sentences keep it friendly, not stiff. Never mix in "tu".
- Leave the pronoun out where the verb carries it: "Prisijunkite ir balsuokite", not "Jūs prisijunkite". Use "jūsų" only when it helps meaning ("Jūsų paskyra").
- Requests: imperative plural ("Bandykite dar kartą.", "Įveskite el. pašto adresą."). Add "prašome" sparingly, only where English says "please".
- The product and team speak as "mes": "Išsiuntėme jums nuorodą."
- **Avoid gendered forms for the reader and for placeholders.** Finite verbs have no gender ("{name} pakomentavo", "Prisijungėte kaip {email}") so prefer them. Participles and adjectives do have gender ("prisijungęs / prisijungusi"): never use them about the reader or a {name}. Reword: "Esate prisijungę" is wrong for one person, write "Prisijungėte" or "Prisijungta kaip {email}". Neuter participles are fine: "Balsuota", "Išsaugota".

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Sukurti įrašą", never "Sukurti Įrašą". Months, weekdays and language names are lowercase ("gruodis", "pirmadienis", "lietuvių").
- **Buttons and menu items use the infinitive** (Lithuanian norm): "Išsaugoti", "Atšaukti", "Ištrinti", "Redaguoti", "Prisijungti", "Pridėti žymą", "Kopijuoti nuorodą".
- Section titles and tabs use nouns: "Nustatymai", "Pranešimai", "Atsiskaitymai".
- Progress states: neuter present passive participle + "…": "Išsaugoma…", "Įkeliama…", "Siunčiama…".
- Done states and toasts: neuter past passive participle or a short sentence: "Išsaugota", "Nukopijuota", "Įrašas ištrintas.", "Nepavyko išsaugoti žymos."
- Errors: "Nepavyko …" + infinitive: "Nepavyko įkelti pokalbių."
- Empty states: "Kol kas įrašų nėra", "Nieko nerasta".
- Confirm dialogs: "Ištrinti įrašą?" / "Ar tikrai norite ištrinti šį įrašą?"
- Short labels stay short. If Lithuanian runs long, drop words; never invent abbreviations (standard ones like "el.", "d.", "min." are fine).

## Placeholders and declension (most important Lithuanian rule)

Lithuanian declines nouns in seven cases; a placeholder ({name}, {board}, {workspace}) cannot be declined.

- **Keep the placeholder in the nominative.** Put a declinable noun before it that carries the case: "lentoje „{board}“", "darbo srityje „{workspace}“", "naudotojo {name} atsakymas", "į būseną „{status}“".
- Or put the placeholder as the subject: "{name} atsakė į jūsų užklausą".
- Or use a colon frame: "Būsena: {status}", "Lenta: {board}", "Terminas: {date}".
- Titles in quotes work as names: "Įrašas „{postTitle}“ perkeltas į būseną „{newStatus}“".
- Dates: "iki {date}", "nuo {date}", "{date}" alone are fine (the app formats the date).
- Never add an ending to a placeholder ("{name}ui" is wrong).

## Plurals

- CLDR categories for Lithuanian: **one, few, many, other**. Give all four in every plural.
  - one: 1, 21, 31… (not 11) → nominative singular "# įrašas"
  - few: 2 to 9, 22 to 29… (not 12 to 19) → nominative plural "# įrašai"
  - many: decimals (1,5) → genitive singular "# įrašo"
  - other: 0, 10 to 20, 30, 40… → genitive plural "# įrašų"
- Example: `{count, plural, one {# balsas} few {# balsai} many {# balso} other {# balsų}}`.
- The verb agrees in number only: "1 įrašas laukia", "3 įrašai laukia" (3rd person is the same). Participles agree in gender and number: put them inside each branch.
- Keep `=0`, `=1` and other exact branches the English has, and keep `select` and `selectordinal` structures exactly. Ordinals are written "1-as", "2-as" only when needed; selectordinal needs only `other` in Lithuanian, but keep the English categories.

## Punctuation and spacing

- Quotation marks: „taip“ (low „ opening, high “ closing). Nested: ‚taip‘. Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "nuo 9:00 iki 17:00", "nuo 1 iki 5".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Ieškoti…".
- Commas before subordinate clauses (kad, kuris, kai, nes, jei, kol) as Lithuanian grammar requires.
- Abbreviations: "el. paštas", "el. laiškas" (dot and space). Acronyms are not declined: "per SSO", "API raktas", "CSV failas", "URL adresas". An English word that must be declined takes an apostrophe: "webhook'as", "webhook'ą".

## Dates, times, numbers

- The app formats dates. When a date is written in text: "2026 m. gruodžio 3 d.", short "2026-12-03".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a space: "1 234,5".
- Percent with a space: "50 %". Placeholder form: "{pct} %" unless the placeholder already includes the sign.
- Currency as the app formats it; in text keep what the source has ("10 USD").
- Units in text: "5 min.", "3 val.", "7 d." are fine in tight labels; spell out in sentences.
- Relative time: "prieš 3 dienas", "po 5 minučių", "ką tik".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface) and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Terms used as-is: API, SLA, CSAT, SSO, IdP, OAuth, URL, URI, DNS, MCP, CSV, PDF, JSON, Markdown, npm, webhook. "AI" becomes "DI" (dirbtinis intelektas) except inside "Quackback AI". Code, keys, URLs, placeholder names and example email domains are never translated; translate example names and local parts ("visitor@example.com" → "lankytojas@example.com", "Jane Doe" → "Ona Jonaitė").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a category called "General") stay in English inside „“ quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Lithuanian nouns; never decline a placeholder. Address the reader with jūs (lowercase); see the conventions above.
