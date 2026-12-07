# Czech (cs) conventions

Read with `cs.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Vykání everywhere** (admin, portal, widget, help center, emails), with lowercase "vy", "váš", "vám". This is the Czech software norm. It reads friendly, not stiff, when sentences are short and plain. Never mix in tykání.
- Leave the pronoun out where the verb already carries it: "Přihlaste se a hlasujte", not "Vy se přihlaste". Use "váš" only when it helps meaning ("Váš účet").
- Requests: imperative plural ("Zkuste to znovu.", "Zadejte e-mail."). Add "prosím" sparingly, only where English softens with "please".
- The product and team speak as "my": "Poslali jsme vám odkaz."
- **Avoid gendered forms for the reader and for placeholders.** Czech past tense shows gender ("hlasoval / hlasovala"). For the reader use passive, neuter or present: "Hlasováno", "Váš hlas byl započten", "Odebíráte novinky", not "Hlasoval jste". For a person in a placeholder, reword so the verb does not agree with them: "Odpověď od {name}", "{name}: nový komentář", "Přiřazeno: {name}". Only if there is no other way, write "(a)": "{name} přidal(a) komentář".

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Vytvořit příspěvek", never "Vytvořit Příspěvek". Months, weekdays and language names are lowercase ("prosinec", "pondělí", "čeština").
- **Buttons and menu items use the infinitive** (the Czech norm): "Uložit", "Zrušit", "Smazat", "Upravit", "Přihlásit se", "Přidat štítek", "Kopírovat odkaz".
- Section titles and tabs use nouns: "Nastavení", "Oznámení", "Fakturace".
- Progress states: noun + "…": "Ukládání…", "Načítání…", "Odesílání…".
- Done states and toasts: neuter passive participle or a short sentence: "Uloženo", "Zkopírováno", "Příspěvek byl smazán.", "Štítek se nepodařilo uložit."
- Errors: "Nepodařilo se …" + infinitive: "Nepodařilo se načíst konverzace."
- Empty states: "Zatím žádné příspěvky", "Nic nenalezeno".
- Confirm dialogs: "Smazat příspěvek?" / "Opravdu chcete smazat tento příspěvek?"
- Short labels stay short. If Czech runs long, drop words; never invent abbreviations.

## Placeholders and declension (most important Czech rule)

Czech declines nouns by case; a placeholder ({name}, {board}, {workspace}) cannot be declined.

- **Keep the placeholder in the nominative.** Put a declinable noun before it that takes the case: "na nástěnce {board}", "v pracovním prostoru {workspace}", "od uživatele {name}", "do stavu {status}".
- Or use a colon frame: "Stav: {status}", "Nástěnka: {board}", "Termín: {date}".
- Quoted titles work as names in the nominative: "Příspěvek „{postTitle}“ byl přesunut do stavu {newStatus}".
- Dates: "do {date}", "od {date}", "dne {date}" are fine (the app formats the date in Czech).
- Never add a suffix to a placeholder ("{name}ovi" is wrong).

## Plurals

- CLDR categories for Czech: **one, few, many, other**. Give all four in every plural.
  - one: 1 → "# příspěvek"
  - few: 2 to 4 → "# příspěvky"
  - other: 0, 5 and up → "# příspěvků"
  - many: decimals (1,5) → genitive singular: "# příspěvku", "# hodiny", "# dne"
- Example: `{count, plural, one {# hlas} few {# hlasy} many {# hlasu} other {# hlasů}}`.
- Verb agreement follows the count: "1 příspěvek čeká", "3 příspěvky čekají", "5 příspěvků čeká". Put the verb inside each branch when the sentence needs it.
- Keep `=0`, `=1` and other exact branches the English has, and keep `select` and `selectordinal` structures exactly. Ordinals are written "1.", "2."; selectordinal needs only `other` in Czech, but keep the English categories.

## Punctuation and spacing

- Quotation marks: „takto“ (low „ opening, high “ closing). Nested: ‚takto‘. Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "od 9:00 do 17:00", "1 až 5".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Hledat…".
- Comma before subordinate clauses (že, který, když, protože, aby) as Czech grammar requires.
- Hyphenated forms: "e-mail", "e-mailová adresa". Abbreviations stay unchanged and are not declined with a hyphen: "klíč API", "přes SSO", "soubor CSV".

## Dates, times, numbers

- The app formats dates. When a date is written in text: "3. prosince 2026", short "3. 12. 2026" (spaces after the dots).
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a space: "1 234,5".
- Percent with a space: "50 %" (as a noun). Placeholder form: "{pct} %" unless the placeholder already includes the sign.
- Currency as the app formats it; in text keep what the source has ("10 USD").
- Relative time: "před 3 dny", "za 5 minut", "právě teď".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface) and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Terms used as-is in Czech IT: AI, widget, webhook, workflow, lead, bot, spam, API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, Markdown, npm. Code, keys, URLs, placeholder names and the domains of example emails are never translated; translate example names and local parts ("visitor@example.com" → "navstevnik@example.com", "Jane Doe" → "Jana Nováková").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a category called "General") stay in English inside „“ quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Czech nouns. Address the reader with vy (lowercase); see the conventions above.
