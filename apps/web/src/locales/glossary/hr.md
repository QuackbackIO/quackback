# Croatian (hr) conventions

Read with `hr.json` in this folder. Glossary terms are fixed: use them.
Write standard Croatian (hrvatski standardni jezik), never Serbian or Bosnian variants: "spremi" not "sačuvaj", "tvrtka" not "firma", "obavijest" not "obaveštenje", "tisuća" not "hiljada", "točka" not "tačka", "lozinka" not "šifra", "datoteka" not "fajl", "uvjet" not "uslov".

## Register and form of address

- **Polite "vi", lowercase, everywhere**: admin, portal, widget, help center, emails. This is the Croatian software norm. Friendly and plain, never bureaucratic ("Molimo Vas da…" is too stiff; write "Pokušajte ponovno.").
- Never capitalise "vi/vaš" ("vaš radni prostor"), never mix in "ti" forms in sentences.
- **Buttons and menu commands use the short imperative** (the Croatian UI convention, not "ti" address): "Spremi", "Odustani", "Izbriši", "Uredi", "Dodaj oznaku", "Kopiraj poveznicu". Sign in/out/up buttons use the noun: "Prijava", "Odjava", "Registracija".
- Instructions, hints, errors and emails use the vi imperative: "Prijavite se za glasovanje", "Unesite adresu e-pošte", "Pokušajte ponovno."
- The team and product speak as "mi": "Poslali smo vam poveznicu."

## Gender (most important Croatian rule)

Past tense and adjectives are gendered; we never know the gender of a person or of a placeholder value.

- Reader ("vi"): plural masculine is the correct polite form for anyone: "Glasovali ste", "Prijavljeni ste".
- Another person ({name}, {actor}): avoid a gendered verb. Reword to the object or a noun: "Objavu je spojio {actor}" is still gendered, so prefer "{actor}: objava spojena", "Spojeno ({actor})", "Dodjela: {name}", "Promjena statusa: {actor}". Only if no rewording reads well, write "je spojio/la".
- Presence and state labels use the neuter or a noun: "Odsutno", "Na mreži", "Dodijeljeno", "Riješeno".

## Placeholders and case

Croatian declines nouns; a placeholder value cannot be declined.

- **Keep a placeholder in the nominative** by putting a declinable noun before it: "na ploči {board}", "u radnom prostoru {workspace}", "od korisnika {name}", "za tvrtku {company}". Never "{board}-u".
- A placeholder may stand alone as a subject or after a colon: "{name} odgovara…", "Ploča: {board}".
- Dates in placeholders get a frame: "Rok: {date}", "Odgođeno do {date}" (a formatted date reads fine after "do", "od", "na dan").
- Abbreviations and English names decline with a hyphen: "SLA-a", "URL-a", "API-ja", "PDF-a", "Slacku", "GitHubu" (brand names: suffix directly; abbreviations: hyphen).

## Plurals

- CLDR categories for Croatian: **one, few, other**. Give all three every time, even when English has only `one`/`other`.
  - one: 1, 21, 31, 101 (not 11): "# objava", "# glas", "# član tima"
  - few: 2-4, 22-24 (not 12-14): "# objave", "# glasa", "# člana tima"
  - other: 0, 5-20, 25…: "# objava", "# glasova", "# članova tima"
- Example: `{count, plural, one {# razgovor} few {# razgovora} other {# razgovora}}`. Verbs and adjectives agree too: one "# nova objava čeka", few "# nove objave čekaju", other "# novih objava čeka".
- `=0` and `=1` branches in the source stay as written; still add `few`.
- Keep `select` and `selectordinal` structures exactly. `selectordinal` in Croatian has only **other**; ordinals are number + period: "1.", "2.", so write `other {#.}` (and keep any extra categories the source has, all as `#.`).

## Capitalisation

- **Sentence case** in titles, buttons, menus, tabs and labels: "Nova objava", "Postavke radnog prostora", never "Postavke Radnog Prostora".
- Lowercase in text: months, weekdays, languages, nationalities ("prosinac", "ponedjeljak", "hrvatski").
- Product and feature names marked capitalised in the glossary keep their capital: Quackback, Quackback AI, Copilot, Messenger. "Novosti" is capitalised only as a section name.

## Punctuation and spacing

- Quotation marks: „ovako“ (low „ opening, high “ closing). Nested: ‚ovako‘. No straight quotes in visible text.
- No em or en dashes. Use a comma, colon or a new sentence. Ranges: "od 9:00 do 17:00", "1-5" with a plain hyphen only in compact tables, otherwise "od 1 do 5".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Pretraživanje…", "Učitavanje…".
- Labels ending in a colon keep it only if English has it.
- Compound terms: "e-pošta", "e-poruka", "web-stranica" (hyphen).

## Dates, times, numbers

- The app formats dates. When a date is written out in text: "3. prosinca 2026." (day with period, month name in genitive, lowercase, year with period at sentence end). Short "3. pro 2026."; numeric "3. 12. 2026.".
- Time: 24-hour clock, "14:30". Time zones as in the source ("UTC").
- Numbers: decimal comma, thousands with a dot or non-breaking space as the app formats: "1.234,5". Percent with a space: "50 %".
- Relative time: "prije 3 dana", "za 5 minuta", "upravo sada".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger, and all brand and service names (Slack, GitHub, HubSpot, Jira, Linear, Stripe, Google, Microsoft, ntfy…). Technical terms used as-is in Croatian IT: widget, webhook, API, SLA, CSAT, SSO, OAuth, MCP, URL, CSV, PDF, JSON, Markdown, HTML, DNS, SPF, DKIM, DMARC, spam, bot, lead. "AI" stays "AI" (not "UI"). Code, keys, URLs, placeholder names and CLI commands are never translated. In examples, translate names and local parts but keep the domain: "visitor@example.com" becomes "posjetitelj@example.com".

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Default names quoted in English text (like a board called "General") stay in English inside „“.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Croatian nouns. Address the reader with vi (lowercase); buttons use the short imperative (Spremi, Odustani). See the conventions above.
