# Slovak (sk) conventions

Read with `sk.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Vykanie (formal "vy") everywhere**: admin, portal, widget, help center, emails. This is the Slovak software norm; tykanie in Slovak UI reads as a casual consumer app. Friendly and plain, never stiff or bureaucratic.
- Pronouns are **lowercase** in UI text: "váš účet", "vaše príspevky". Do not use the letter-style capitalised "Vy/Váš", not even in emails, so the whole product stays consistent.
- Leave the pronoun out where the verb already says it: "Prihláste sa a hlasujte", not "Vy sa prihláste".
- Requests: imperative plural: "Skúste to znova.", "Zadajte e-mail." Add "prosím" only where English is apologetic or asks a favour.
- The product and team speak as "my": "Poslali sme vám odkaz."
- **Gender:** Slovak past tense agrees with the subject's gender, which a placeholder cannot tell us. Prefer, in order: (1) a form without past-tense agreement: present tense, a noun or a label ("Príspevok zlúčil {actor}" guesses the gender; write "Zlúčenie príspevku: {actor}" or "{actor} zlučuje príspevok" when the action is live); (2) a frame noun as the subject: "Člen tímu {name} pridal komentár"; (3) only as a last resort "pridal(a)". Addressing the reader never needs gender with vykanie in the present and imperative; for the past use the plural form ("Prihlásili ste sa"), which is gender-neutral.

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised: "Vytvoriť príspevok", never "Vytvoriť Príspevok". Months, weekdays and language names are lowercase ("december", "pondelok", "slovenčina").
- **Buttons and menu items use the infinitive** (Slovak software norm): "Uložiť", "Zrušiť", "Odstrániť", "Upraviť", "Prihlásiť sa", "Pridať tag".
- Headings and tabs use nouns: "Nastavenia", "Upozornenia", "Vlastné polia".
- Progress states: reflexive present + "…": "Ukladá sa…", "Načítava sa…", "Odosiela sa…".
- Done states and toasts: neuter participle or a short sentence: "Uložené", "Skopírované", "Príspevok bol odstránený.", "Tag sa nepodarilo uložiť."
- Empty states: "Zatiaľ žiadne príspevky", "Žiadne výsledky".
- Confirm dialogs: "Odstrániť príspevok?" or "Naozaj chcete odstrániť tento príspevok?"
- Errors: "Niečo sa pokazilo. Skúste to znova."
- Short labels stay short. If Slovak runs long, drop words; do not invent abbreviations.

## Placeholders and cases

Slovak declines nouns, but a placeholder value cannot be declined.

- Never put a placeholder where it would need a case other than the nominative. Put a frame noun before it and decline the noun: "na nástenke {board}", "do pracovného priestoru {workspace}", "pre používateľa {name}" (or reword: "Pozvánka: {workspace}").
- Placeholders as the subject or in a label after a colon are safe: "{name} hlasuje", "Nástenka: {board}".
- Dates: "do {date}", "od {date}" (genitive after these is fine since a formatted date does not decline). Avoid "{date}-ho" or any suffix glued to a placeholder.
- Keep word order natural; move the placeholder anywhere the sentence needs it.

## Plurals

- CLDR categories for Slovak: **one, few, many, other**. Give all four, every time, in `plural`.
  - `one`: 1 → "# príspevok"
  - `few`: 2 to 4 → "# príspevky"
  - `many`: decimals only (1,5) → genitive singular "# príspevku"
  - `other`: 0 and 5+ → "# príspevkov"
  - Example: `{count, plural, one {# hlas} few {# hlasy} many {# hlasu} other {# hlasov}}`
- Verb agreement follows the number: "1 príspevok čaká", "3 príspevky čakajú", "5 príspevkov čaká".
- `=0` and other exact branches in the English stay as they are; add translations, do not drop them.
- `selectordinal` in Slovak has only **other**; ordinals are number + period: "#.". Keep `select` structures exactly.

## Punctuation and spacing

- Quotation marks: „takto“ (low „ opening, high “ closing). Nested: ‚takto‘. Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "od 9:00 do 17:00", "1 až 5".
- No space before ":", "?", "!", ";", one space after.
- Ellipsis: one character "…", no space before: "Hľadať…".
- Comma before subordinate clauses (že, ktorý, keď, aby, ak), as Slovak grammar requires.
- Hyphenated: "e-mail", "e-mailová adresa". Abbreviations decline with a hyphen only when spelling needs it; prefer a frame noun: "kľúč API", "cez SSO", "súbor CSV".

## Dates, times, numbers

- The app formats dates; written in text: "3. decembra 2026", short "3. 12. 2026" (spaces after the periods), without year "3. decembra".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a (non-breaking) space: "1 234,5". Percent with a space: "50 %".
- Currency as the app formats it; in text "10 €", "10 USD" or "$10" as the source has it.
- Relative time: "pred 3 dňami", "o 5 minút", "práve teraz".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface), and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Terms used as-is in Slovak IT: AI, widget, webhook, API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, Markdown, npm, MCP, spam, chat, online, tag. They decline as Slovak nouns where needed ("vo widgete", "webhooky", "tagy"). Code, keys, URLs and placeholder names are never translated; example people and email local parts may be localised ("navstevnik@example.com").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names quoted in English text (like a board called "General") stay in English inside „“.

## From the glossary

- note: Use these exactly, in labels and in running text, inflected as normal Slovak words. Lowercase in running text unless the entry is a name (Novinky, Messenger, Copilot, Quackback AI). Capitalised entries are labels/status names shown as written.
