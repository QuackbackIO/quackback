# Slovenian (sl) conventions

Read with `sl.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Vikanje everywhere** (admin, portal, widget, help center, emails): this is the Slovenian software norm. Polite and warm, never stiff or bureaucratic. Never mix in tikanje in sentences.
- "vi" is lowercase in the UI; leave the pronoun out where the verb shows it: "Prijavite se, da glasujete.", "Vaš delovni prostor je pripravljen."
- **Buttons, menu items and short commands use the 2nd person singular imperative**, as Slovenian software does: "Shrani", "Prekliči", "Izbriši", "Dodaj oznako", "Kopiraj povezavo". Sentences, instructions, hints and errors use vikanje: "Vnesite e-poštni naslov.", "Poskusite znova."
- Past tense with vi uses the masculine plural participle, the accepted norm: "Naročeni ste", "Prijavljeni ste kot {name}". Prefer wording that avoids it when easy ("Naročnina je aktivna").
- The team and product speak as "mi": "Poslali smo vam povezavo."
- Gender: a placeholder can name anyone. Where easy, avoid a past participle agreeing with {name}/{actor}: use a noun or passive frame ("Prispevek je združen. Združitev: {actor}"). Where no neutral form reads naturally, use the generic masculine ("{actor} je združil prispevek"), which is standard Slovenian. Never write "je združil(a)" or slashes.

## Buttons, menus, labels

- **Sentence case**: only the first word and proper names capitalised. "Ustvari prispevek", never "Ustvari Prispevek". Months, weekdays and language names are lowercase ("december", "ponedeljek", "slovenščina").
- Tabs, headings and nav items are nouns: "Nastavitve", "Pregled", "Nabiralnik", "Prijava".
- Progress states: "Shranjevanje …", "Nalaganje …", "Pošiljanje …".
- Done states and toasts: participle or short sentence: "Shranjeno", "Kopirano", "Prispevek je izbrisan.", "Oznake ni bilo mogoče shraniti."
- Empty states: "Še ni prispevkov", "Ni rezultatov".
- Confirm dialogs: "Želite izbrisati ta prispevek?"; button "Izbriši".
- Short labels stay short. If Slovenian runs long, drop words; do not invent abbreviations.

## Placeholders and declension

- A placeholder cannot be declined. Never attach an ending to it ("{board}u" is wrong). Put a declinable noun in front and let that carry the case: "v delovnem prostoru {workspace}", "na tabli {board}", "z oznako {tag}", "uporabniku {name}".
- A placeholder alone as subject (nominative) is fine: "{name} vas je povabil v …" (generic masculine, see above).
- Dates from a placeholder need a frame: "Rok: {date}", "Odloženo do {date}", "Objavljeno {date}".

## Plurals

- CLDR categories for Slovenian: **one, two, few, other**. Give all four in every plural, even where English has only one/other.
  - one: 1, 101, 201 … "# prispevek"
  - two: 2, 102 … "# prispevka" (dual)
  - few: 3, 4, 103, 104 … "# prispevki"
  - other: 0, 5 to 100, decimals … "# prispevkov" (genitive plural)
- Verbs agree: one "je", two "sta", few "so", other "je" with genitive plural: "# prispevek čaka", "# prispevka čakata", "# prispevki čakajo", "# prispevkov čaka".
- Keep exact branches (`=0`, `=1`) from the English as they are and translate them normally; still give all four categories.
- `select` structures stay exactly as in English. `selectordinal` in Slovenian has only **other**; write ordinals as number + period ("1.", "2."), so add `other {#.}` and keep any English branches valid.

## Punctuation and spacing

- Quotation marks: »tako« (Slovenian typographic). Nested: „tako“. Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "od 9:00 do 17:00", "od 1 do 5".
- No space before ":", "?", "!", ";"; one space after.
- Ellipsis: one character "…" preceded by a space when it stands for unfinished text after a full word, as in Slovenian software: "Nalaganje …", "Iskanje …".
- Hyphen after abbreviations that take an ending: "SLA-ja", "API-ja", "URL-ja", "PDF-ja"; better still, frame them with a noun: "ključ API", "naslov URL", "datoteka PDF".
- "e-pošta", "e-poštni naslov" always with a hyphen.

## Dates, times, numbers

- Dates are formatted by the app. Written in text: "3. 12. 2026" (spaces after the periods) or "3. decembra 2026"; short "3. dec.".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: decimal comma, thousands with a period from five digits up, as the app formats: "12.345,5", "1234". Percent with a space: "50 %".
- Currency as the app formats it; in text "10 €", "10 USD" or "$10" as the source has it.
- Relative time: "pred 3 dnevi", "čez 5 minut", "pravkar".

## Stays in English

Quackback, Quackback AI, Copilot, Messenger (the chat surface), and all brand names (Slack, GitHub, HubSpot, Stripe, Google …). Technical terms used as-is in Slovenian IT: AI, API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, Markdown, npm, webhook, bot. "widget" is "gradnik" (glossary). Code, keys, URLs, placeholder names and example email domains are never translated; translate example names and local parts ("visitor@example.com" → "obiskovalec@example.com").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (a category called "General") stay in English inside »« quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Decline as normal Slovenian nouns (counts: one/two/few/other forms are given for frequent nouns). Sentences address the reader with vi (vikanje, lowercase); buttons and menu items use the short imperative (Shrani, Prekliči). See the conventions above.
