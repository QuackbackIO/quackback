# Danish (da) conventions

Use these with `da.json` in this folder. The glossary decides every product term; if a term is not there, check how the same English word was translated elsewhere in your part and stay consistent.

## Register

- Address the reader as **du** (dig, din, dit, dine), as Danish software does (Microsoft, Google, Apple). Never "De".
- Tone: friendly, plain and direct, like a helpful colleague. Not stiff, not slangy, no exclamation marks unless English has one.
- Customer-facing text (portal, widget, help center, emails) uses the same "du" form.
- Write "vi" for the workspace team where English says "we".

## Capitalisation

- Sentence case everywhere: only the first word and proper names get a capital. "Opret ny tavle", not "Opret Ny Tavle".
- Nouns are lowercase. Do not copy German noun capitals from de.json.
- Months and weekdays are lowercase: "mandag", "3. december".
- Proper names keep their capitals: Quackback, Quackback AI, Copilot, Messenger, provider names (Slack, GitHub, Jira).
- Workspace-written names arrive through placeholders; never change them.

## Buttons and labels

- Buttons use the imperative, without accent: Gem, Slet, Annuller, Opret, Rediger, Importer, Arkiver, Filtrer, Opgrader (Microsoft Danish style).
- Keep labels as short as the English. Drop articles and "venligst".
- Verb vs noun pairs: "Log ind" (verb) vs "login" (noun); "Svar" (verb and noun); "Kommenter" (verb) vs "kommentar" (noun).
- Agree ny/nyt/nye and adjectives with the noun's gender from the glossary: "Nyt opslag", "Ny samtale", "Nye sager".
- Tooltips, empty states and errors are full sentences with a final period. Labels, buttons and menu items have none.

## Grammar notes for parallel translators

- Definiteness is a suffix (tavlen, opslaget). Use exactly the forms in the glossary.
- Never glue a suffix onto a placeholder. "{board}-tavlen" is wrong; write "tavlen {board}" or restructure.
- Compounds are written closed: feedbacktavle, hjælpeartikel, supportindbakke, e-mailadresse.
- Use a hyphen only after an abbreviation, number, brand or placeholder: AI-agent, API-nøgle, SSO-login, Slack-kanal, 2-trinsbekræftelse.
- Danish is verb-second: "I morgen sender vi", not "I morgen vi sender".
- Plural nouns after numbers go inside the ICU plural, never after it.

## Punctuation

- **No em or en dashes at all.** Danish normally uses the en dash for asides and ranges, and both are banned here.
  - For an aside, use a comma, a colon or a new sentence.
  - For a range, use a hyphen without spaces ("10-12") or write "fra 10 til 12".
- Quotes: »…« (guillemets pointing in) for quoted text and names: Spørg AI om »{query}«. Keep English straight quotes only inside code.
- Colon: no space before it. After a colon, use lowercase unless a full sentence or a name follows.
- Ellipsis: use the single character "…", with no space before it in "Indlæser…".
- Commas: no "startkomma" before a subordinate clause; add a comma only where it helps reading.

## Numbers, dates and times

- Format real values through placeholders; the app formats them for the locale. Only literal numbers in text follow these rules.
- Decimal comma, period for thousands: 12.345,6.
- Percent has a space: "42 %" (write "{pct} %" when the English is "{pct}%").
- Dates: "3. december 2026", or "3.12.2026" when short. Never month-first.
- Times use a 24-hour clock with a period: "kl. 14.30". Use "kl." before a time in a sentence.
- Units have a space: "5 MB", "30 min.". Short labels may use the usual abbreviations: "t" (hours), "min.", "sek.".

## English kept as is

- Always kept: Quackback, Quackback AI, Copilot, Messenger, provider and product names, code, URLs, keys, placeholders and tags.
- Abbreviations stay as they are: AI (never KI), API, SSO, SLA, CSAT, DNS, MCP, OAuth, URL, CSV, PDF.
- Loanwords Danish software uses: feedback, roadmap, widget, workflow, webhook, tag, lead, token, dashboard, branding, skill, connector, issue, online, upload, login, spam.
- The values that equal English, such as "Feedback", "Status" and "Team", are listed in `same_as_english` in the glossary. The parity test needs them on its allow list.
- Everything else gets translated. Do not keep English words where a normal Danish word exists ("indstillinger", not "settings").

## Plurals

- Danish cardinal plurals need **one** and **other** (Intl.PluralRules('da')). Give both in every plural.
- Keep `=0` and other exact selectors whenever the English has them.
- For whole numbers "one" is only 1, so `#` in "one" is fine: `{count, plural, one {# samtale} other {# samtaler}}`.
- Ordinals (selectordinal) need only **other**: "{n}." covers them all.
- Keep select branches (`male`, `female`, `other`, custom keys) exactly as in English.
