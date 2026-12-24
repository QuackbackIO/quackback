# Catalan (ca) conventions

Read with `ca.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Tu everywhere** (admin, portal, widget, help center, emails). This is the norm in current Catalan software and matches the friendly tone of the Spanish catalogue. Never mix in vós or vostè.
- Leave the pronoun out where the verb carries it: "Inicia la sessió i vota", not "Tu inicia…". Use "el teu / la teva" only when it helps meaning ("El teu compte").
- Requests: imperative ("Torna-ho a provar.", "Introdueix el correu."). Add "si us plau" only where the English says "please".
- The product and the team speak as "nosaltres": "T’hem enviat un enllaç."
- **Avoid gendered forms for the reader and for people in placeholders.** Not "Benvingut", but "Et donem la benvinguda". Not "Estàs subscrit", but "Tens la subscripció activa" or the bare state "Subscrit". The perfect past does not show gender, so prefer it: "{name} ha comentat", "{name} t’ha esmentat". Never write "/a" or "(a)" endings.

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Crea una publicació", never "Crea una Publicació". Months, weekdays and language names are lowercase ("desembre", "dilluns", "català").
- **Buttons and menu items use the imperative (tu)**: "Desa", "Cancel·la", "Suprimeix", "Edita", "Inicia la sessió", "Afegeix una etiqueta", "Copia l’enllaç". Short buttons may drop the article ("Afegeix etiqueta") when space is tight; be consistent within one screen.
- Section titles and tabs use nouns: "Configuració", "Notificacions", "Facturació".
- Progress: "S’està desant…", "S’està carregant…", "S’està enviant…".
- Done states and toasts: impersonal "s’ha": "S’ha desat", "S’ha copiat", "S’ha suprimit la publicació.". A bare state label agrees with its noun: "Publicada" (publicació), "Publicat" (article).
- Errors: "No s’ha pogut …" + infinitive: "No s’han pogut carregar les converses."
- Empty states: "Encara no hi ha publicacions", "No s’ha trobat res".
- Confirm dialogs: "Vols suprimir la publicació?" / "Segur que vols suprimir aquesta publicació?"
- Short labels stay short. If Catalan runs long, drop words; never invent abbreviations.

## Apostrophe, elision and placeholders (most important Catalan rule)

- **Always write the apostrophe as ’ (U+2019)**: "l’equip", "d’ajuda", "s’ha desat". A straight ' is a quote character in ICU MessageFormat: "l'{board}" or "d'{name}" silently breaks the placeholder. Never use '.
- Write l·l with the middle dot (U+00B7): "col·lecció", "cancel·la".
- **Never elide or contract before a placeholder**: you cannot know whether {name} starts with a vowel. Put a noun before it that takes the article: "l’espai de treball {workspace}", "al tauler {board}", "a l’estat {status}", "de part de {name}" (not "d’{name}", not "de l’{name}").
- Or use a colon frame: "Estat: {status}", "Tauler: {board}", "Data: {date}".
- No personal article (en, na, la) before a person placeholder: "{name} ha respost", "Resposta de {name}" (if "de" before a vowel name looks odd, use "Resposta: {name}").
- Quoted titles work as names: "S’ha mogut la publicació «{postTitle}» a l’estat {newStatus}."
- Never add a suffix to a placeholder.

## Plurals

- CLDR cardinal categories for Catalan: **one, many, other**.
  - one: 1 → "# vot"
  - other: 0, 2 and up → "# vots"
  - many: only very large compact numbers (1 milió). Optional: the validator accepts a plural with one + other. Add `many` (same text as other) only if you want.
- Example: `{count, plural, one {# vot} other {# vots}}`.
- Agreement follows the count: "1 publicació pendent", "3 publicacions pendents". Put the verb inside each branch when the sentence needs it.
- Keep `=0`, `=1` and other exact branches the English has, and keep `select` and `selectordinal` structures exactly. Ordinal categories: one (1r, 3r), two (2n), few (4t), other (5è). For a "selectordinal" write `{n, selectordinal, one {#r} two {#n} few {#t} other {#è}}`, or `#a` for feminine ("1a vegada").

## Punctuation and spacing

- Quotation marks: «així». Nested: “així”. Never straight " in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "de 9:00 a 17:00", "de l’1 al 5".
- Only a closing "?" and "!" (no ¿ ¡). No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Cerca…".
- Abbreviations and acronyms keep their form; articles elide by sound: "l’SLA", "l’API", "la IA", "l’URL" (f.), "el CSV".

## Dates, times, numbers

- The app formats dates. When a date is written in text: "3 de desembre de 2026", with elision before vowels: "1 d’abril", "d’agost", "d’octubre". Short form "3/12/2026".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a point: "1.234,5".
- Percent with a space: "50 %". Placeholder form: "{pct} %" unless the placeholder already includes the sign.
- Currency as the app formats it; in text keep what the source has ("10 USD").
- Relative time: "fa 3 dies", "d’aquí a 5 minuts", "ara mateix".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface) and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Terms used as-is in Catalan IT: widget, webhook, bot, spam (inbox folder), SLA, CSAT, SSO, OAuth, API, URL, CSV, PDF, JSON, Markdown, npm. "AI" becomes "IA" except inside "Quackback AI". Code, keys, URLs, placeholder names and the domains of example emails are never translated; translate example names and local parts ("visitor@example.com" → "visitant@example.com", "Jane Doe" → "Laia Puig").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a board called "General") stay in English inside «» quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text; capitalise only the first word of a label. Address the reader with tu; see the conventions above. Always write the apostrophe as ’ (U+2019), never '.
