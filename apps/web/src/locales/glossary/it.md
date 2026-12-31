# Italian (it) conventions

Read with `it.json` beside this file. Glossary terms win over your own preference.

## Register: "tu"

- Address the reader as **tu**, as Italian software usually does: "Salva le modifiche", "Il tuo spazio di lavoro", "Riprova". Never "Lei", never "voi" for a single reader.
- Friendly and plain, not stiff and not chatty. No "Gentile utente", no exclamation marks unless the English has one.
- Buttons and menu commands: imperative, tu form: "Salva", "Elimina", "Invita un collega", "Accedi". Not the infinitive ("Salvare").
- Headings, tabs and field labels: nouns. "Impostazioni", "Notifiche email".
- "Couldn't save the view" style errors: "Impossibile salvare la vista." or "Non è stato possibile salvare la vista." Follow with "Riprova." when the English says try again.
- Gender of the reader is unknown: avoid participles that agree with "you". "You were mentioned" = "Qualcuno ti ha menzionato", not "Sei stato menzionato". "Welcome" = "Ti diamo il benvenuto" (gender-neutral), not "Benvenuto".

## Capitalisation

- Sentence case everywhere, like the English: "Nuova bacheca", "Orari di apertura". Only the first word and proper names get a capital.
- Section names that act as names keep their capital: Impostazioni, Novità, Analisi, Home, Messenger, Copilot.
- Months and weekdays are lowercase (lunedì, 3 dicembre).

## Punctuation

- Apostrophes: always the typographic ’ (U+2019): "l’articolo", "dell’utente". A straight ' is an ICU escape when it sits before `{`, `}` or `#`, so never write `dell'{name}`.
- Do not elide or put an article directly on a placeholder whose gender you cannot know. Add a noun: "nella bacheca {board}", "lo stato {status}", "di {name}".
- Quotes: straight double quotes as in the English source, "{postTitle}". No « ».
- Colon, question mark, exclamation mark: no space before. "Stato: aperto".
- Keep ellipsis characters exactly as the English writes them (… or ...).
- No em or en dashes. Use a comma, a colon, parentheses or a new sentence.
- Keep the English separators `·` where they appear.

## Numbers and dates

- Numbers and dates arrive formatted through placeholders; keep the placeholder and its format (`{n, number}`, `{date}`). Do not write digits yourself.
- Written out in text: 1.234,5 (dot for thousands, comma for decimals); percent with no space: `{pct}%`.
- Around a date placeholder: "il {date}", "dal {date}", "entro il {date}", "alle {time}". "Renews {date}" = "Si rinnova il {date}". "{n} ago" phrases: "{n} fa".
- Durations: minuti, ore, giorni; abbreviations "min", "h", "g" only where the English abbreviates.

## Plurals

- `Intl.PluralRules('it')` gives one, many, other. Write **one** and **other** in every plural; keep any `=0` / `=1` the English has. `many` (only for exact millions) is not needed.
- `one` covers only 1: `{count, plural, one {# post} other {# post}}`, `{count, plural, one {# conversazione} other {# conversazioni}}`.
- Make adjectives and participles in each branch agree: `one {# bacheca archiviata} other {# bacheche archiviate}`.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, and every brand or provider name (GitHub, Slack, Jira, Linear, Stripe, Google, Microsoft, ntfy, OpenRouter).
Common Italian tech loanwords, invariable and without a plural -s: post, feedback, roadmap, inbox, ticket, team, tag, workflow, webhook, widget, snippet, lead, follower, monitor, launcher, link, file, account, password, email, chat, dashboard, report, spam, claim, avatar, online.
Acronyms: SSO, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF.
Code, keys, URLs, HTTP header names, CLI commands, env variables and `<tags>` stay exactly as written.

## Product words, a reminder

A feedback **board** is a "bacheca". The **changelog** is "Novità" and one entry is an "annuncio". **AI** is "IA" except inside the name Quackback AI. A **teammate** is a "collega". The **workspace** is the "spazio di lavoro". Write each term exactly as the glossary does, every time, so the vocabulary test sees one word per product part.

## Length

Short UI labels stay short: a two-word English button is a two- or three-word Italian button. Drop articles in labels ("Nuovo post", not "Un nuovo post"). If Italian runs long, rephrase rather than abbreviate.
