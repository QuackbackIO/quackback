# Bosnian, Latin (bs) conventions

Read with `bs.json`. Glossary terms win over your own preference. Standard Bosnian (ijekavian, Latin script).

## Bosnian, not Croatian or Serbian

- Ijekavian always: mjesto, vrijeme, primjer, cijena, bilješka, prijevod, posjetilac, djelimičan, ponovo.
- Bosnian word choices: sedmica (never tjedan), hiljada, historija, sačuvati (never spremiti), uslov (never uvjet), tačka, tačno, šablon, dugme, kompanija, općenito, obavještenje, račun (account; invoice is faktura), lozinka.
- Verbs on -irati / -isati as the glossary gives them (registrirati, filtrirati, arhivirati, kopirati, komentarisati). Do not mix -ovati variants.

## Register: "vi"

- Address the reader as **vi**, lowercase (vi, vaš, vam), everywhere: admin, portal, widget, emails. Never ti in sentences. Capital Vi/Vaš is for personal letters, not UI.
- Friendly and plain, not bureaucratic. No "Poštovani korisniče", no exclamation marks unless the English has one.
- Buttons, menu commands and short actions use the **short imperative** (2nd person singular, the Bosnian software norm): "Sačuvaj", "Otkaži", "Izbriši objavu", "Pozovi člana tima", "Prijavi se". Full sentences that talk to the reader use vi: "Sačuvajte promjene prije izlaska.", "Pokušajte ponovo."
- Headings, tabs, field labels: nouns. "Postavke", "Obavještenja e-mailom".
- Confirm questions: "Izbrisati objavu?", "Odbaciti promjene?" (infinitive question).
- Errors: "Prikaz nije sačuvan." or "Nije moguće sačuvati prikaz." then "Pokušajte ponovo." Success: "Sačuvano."
- Gender: the vi past tense is plural ("Glasali ste", "Spomenuti ste u komentaru"), so it fits everyone. For a third person whose gender is unknown ({name}), rephrase into a noun or passive: "Novi komentar od {name}", "Razgovor je dodijeljen osobi {name}", not "{name} je komentarisao/la".
- State labels are neuter past participles: "Planirano", "Riješeno", "Spojeno", "Odgođeno".

## Capitalisation

- Sentence case for every label, button, heading, tab and menu: only the first word and proper names are capitalised. "Novi tiket", "Postavke radnog prostora", never "Novi Tiket".
- Lowercase: language names (bosanski, engleski), months and weekdays (decembar, četvrtak), product parts in running text (ploča, plan razvoja, centar za pomoć), unless the glossary marks them capitalised.
- Kept English names keep their capitals: Quackback, Quackback AI, Copilot, Messenger.

## Punctuation

- Quotes: „ovako“ (low „ U+201E, high “ U+201C) in visible text. Keep straight quotes inside code, HTML attributes and anything the English has in backticks.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges: "od 9 do 17 h", "1 do 5". A hyphen inside a word is fine ("e-mail", "SLA-a").
- `?`, `!`, `:`, `,` as in English, no space before, one space after.
- Keep ellipsis characters exactly as the English writes them (… or ...).
- Labels, buttons and headings get no end period, as in the English.
- An apostrophe before `{`, `}` or `#` is an ICU escape. Bosnian rarely needs a literal apostrophe; do not add one.
- Keep separators like `·` where the English has them.
- Declining a placeholder or Latin word: prefer a noun in front so the placeholder stays bare ("na ploči {board}", "u kanalu {channel}", "osobi {name}"). Only add an ending with a hyphen when unavoidable ("SLA-a", "API-ja").

## Numbers and dates

- Numbers, dates and times arrive formatted through placeholders: 1.234.567,5; "3. decembar 2026."; "u 14:30" (24-hour). Keep the placeholder and its format; never write the number yourself.
- Ordinal and date numerals take a period: "3. decembar", "1. korak". A date at the end of a sentence keeps one period only.
- Around a date or time: "{date}" alone, "do {date}", "od {date}", "u {time}". "Renews {date}" = "Obnavlja se {date}". "{n} ago" = "prije {n}". "in {n}" = "za {n}".
- Literal numbers in English text are written as digits, same as English. Leave digits in code, URLs and versions alone.
- Percent: `{pct}%` with no space, matching the formatter. Currency comes formatted (1.234,50 USD).
- Duration words: sekunda, minuta, sat, dan, sedmica, mjesec, godina. Abbreviate (min, h) only where the English abbreviates.

## Plurals

- `Intl.PluralRules('bs')` gives **one**, **few** and **other**. Write all three in every plural; keep any `=0` / `=1` the English has.
  - one: 1, 21, 31, 101 (not 11): "# glas", "# objava", "# razgovor"
  - few: 2-4, 22-24 (not 12-14): "# glasa", "# objave", "# razgovora"
  - other: 0, 5-20, 25-30, 11-14: "# glasova", "# objava", "# razgovora"
- Example: `{count, plural, one {# komentar} other {# komentara}}` becomes `{count, plural, one {# komentar} few {# komentara} other {# komentara}}`.
- Adjectives and verbs agree too: "{count, plural, one {# nova poruka} few {# nove poruke} other {# novih poruka}}".
- Because `one` covers 21, 31 and so on, never write the literal "1" or "jedan" in a `one` branch; use `#`.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, AI, and every brand or provider name (GitHub, Slack, Jira, Linear, Stripe, Google, Microsoft, ntfy, OpenRouter).
Acronyms: SSO, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF.
Established loanwords, written and declined as Bosnian nouns: widget, webhook, lead, e-mail, link, spam, bot, Markdown.
Code, keys, URLs, HTTP header names, CLI commands, env variables, placeholder names and `<tags>` stay exactly as written.

## Product words, a reminder

A feedback item is an **objava** on a **ploča**; the roadmap is the **plan razvoja**; the changelog section is **Novosti** and one entry is a **novost**. The help center is the **centar za pomoć** with **članci** in **kolekcije**. Support work happens in the **prijemno sanduče**, in **razgovori** and **tiketi**. A teammate is a **član tima**, never "agent"; the AI is the **AI agent**. A tag is an **oznaka**; a workflow is a **tok rada**. Write each term exactly as the glossary does, every time.

## Length

Short UI labels stay short: a one or two word English button stays one to three Bosnian words. Drop filler ("Nova objava", not "Kreiraj novu objavu" when the English says "New post"). If Bosnian runs long, rephrase rather than abbreviate.

## From the glossary

- note: Bosnian, Latin script, ijekavian. Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Bosnian nouns. Address the reader with vi (lowercase) in sentences; standalone buttons use the short imperative. See the conventions above.
