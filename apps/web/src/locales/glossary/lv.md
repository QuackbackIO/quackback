# Latvian (lv) conventions

Read with `lv.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Jūs everywhere** (admin, portal, widget, help center, emails), lowercase "jūs", "jūsu", "jums". This is the Latvian software norm. Keep sentences short and plain so it reads friendly, not stiff. Never mix in "tu". Do not capitalise "Jūs" even in emails.
- Leave the pronoun out where the verb already carries it: "Pierakstieties, lai balsotu", not "Jūs pierakstieties".
- Requests and instructions: 2nd person plural imperative ("Ievadiet e-pasta adresi.", "Mēģiniet vēlreiz."). Add "lūdzu" only where English says "please".
- The product and team speak as "mēs": "Mēs nosūtījām jums saiti."
- **Avoid gendered forms for the reader and for placeholders.** Simple past tense is gender-neutral and safe ("{name} pievienoja komentāru", "{name} nobalsoja"). Active past participles are gendered ("esat balsojis / balsojusi"): replace them with passive or impersonal forms ("Nobalsots", "Jūsu balss ir saskaitīta", "Jūs abonējat jaunumus"). Adjectives describing the reader likewise: reword.

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Izveidot ierakstu", never "Izveidot Ierakstu". Months, weekdays and language names are lowercase ("decembris", "pirmdiena", "latviešu").
- **Buttons and menu items use the infinitive** (the Latvian UI norm): "Saglabāt", "Atcelt", "Dzēst", "Rediģēt", "Pierakstīties", "Pievienot birku", "Kopēt saiti".
- Section titles and tabs use nouns: "Iestatījumi", "Paziņojumi", "Norēķini".
- Progress states: 3rd person present + "…": "Saglabā…", "Ielādē…", "Sūta…", "Meklē…".
- Done states and toasts: passive participle (masculine singular as neutral default, or agreeing with the named noun) or a short sentence: "Saglabāts", "Nokopēts", "Ieraksts ir izdzēsts.", "Birku neizdevās saglabāt."
- Errors: "Neizdevās …" + infinitive: "Neizdevās ielādēt sarunas."
- Empty states: "Vēl nav ierakstu", "Nekas netika atrasts".
- Confirm dialogs: "Dzēst ierakstu?" / "Vai tiešām vēlaties dzēst šo ierakstu?"
- Short labels stay short. If Latvian runs long, drop words; never invent abbreviations.

## Placeholders and declension (most important Latvian rule)

Latvian declines nouns by case; a placeholder ({name}, {board}, {workspace}) cannot be declined.

- **Keep the placeholder as an uninflected name.** Put a declinable noun before it that takes the case: "dēlī {board}", "darbvietā {workspace}", "lietotājam {name}", "uz statusu {status}".
- Or use a colon frame: "Statuss: {status}", "Dēlis: {board}", "Termiņš: {date}", "{name}: jauns komentārs".
- Quoted titles work as names: "Ieraksts „{postTitle}“ pārvietots uz statusu {newStatus}".
- A person placeholder as subject with a simple past verb is fine: "{name} atbildēja".
- Dates: the app formats {date} in the nominative ("3. decembris"), so prepositions that need another case ("līdz", "pēc") read wrong before it. Prefer a colon frame: "Atlikts līdz: {date}", "Termiņš: {date}", "Publicēts: {date}". Where English has a time ({time}, "14:30") "līdz {time}" is fine.
- Never add an ending to a placeholder ("{name}am" is wrong).

## Plurals

- CLDR categories for Latvian: **zero, one, other**. Give all three in every plural.
  - one: 1, 21, 31, 101 … (ends in 1 but not 11) → singular: "# ieraksts"
  - zero: 0, 10 to 20, 30, 40 … → nominative plural: "# ieraksti"
  - other: 2 to 9, 22 … and decimals → nominative plural: "# ieraksti"
- `zero` is not "none": it covers 10, 11, 20 too, so write it as a number + plural, the same text as `other`. Example: `{count, plural, zero {# balsis} one {# balss} other {# balsis}}`.
- Agree adjectives and participles inside each branch: "1 jauns ieraksts", "5 jauni ieraksti". Present-tense verbs are the same in singular and plural ("gaida").
- Keep `=0`, `=1` and other exact branches the English has, and keep `select` and `selectordinal` structures exactly. Ordinals are written "1.", "2."; selectordinal needs only `other` in Latvian, but keep the English categories.

## Punctuation and spacing

- Quotation marks: „šādi“ (low „ opening, high “ closing). Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "no 9:00 līdz 17:00", "1 līdz 5".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Meklēt…".
- Comma before subordinate clauses (ka, kas, kad, lai, jo, ja, kurš) as Latvian grammar requires.
- Hyphenated forms: "e-pasts", "e-pasta adrese". Abbreviations stay unchanged and are not declined: "API atslēga", "ar SSO", "CSV fails", "MI aģents".

## Dates, times, numbers

- The app formats dates. When a date is written in text: "2026. gada 3. decembris" (with a preposition: "līdz 2026. gada 3. decembrim"), short "03.12.2026.".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a space: "12 345,5".
- Percent with no space: "50%". Placeholder form: "{pct}%" unless the placeholder already includes the sign.
- Currency as the app formats it; in text keep what the source has ("10 USD").
- Relative time: "pirms 3 dienām", "pēc 5 minūtēm", "tikko".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface) and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Abbreviations and terms used as-is: API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, Markdown, npm, webhook. "AI" as a generic word becomes "MI" (mākslīgais intelekts), the Latvian norm; the brand "Quackback AI" never changes. Code, keys, URLs, placeholder names and the domains of example emails are never translated; translate example names and local parts ("visitor@example.com" → "apmekletajs@example.com", "Jane Doe" → "Anna Bērziņa").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a category called "General") stay in English inside „“ quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Latvian nouns. Address the reader with jūs (lowercase); see the conventions above.
