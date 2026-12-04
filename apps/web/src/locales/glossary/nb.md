# Norsk bokmål (nb): conventions

Read with `nb.json` in this folder. The glossary wins for product words; this file covers everything else.

## Register and form of address

- Address the reader as **du** (dere only when the text clearly speaks to a whole team). Never De. This is the norm in Norwegian software (Microsoft, Apple, Google).
- Same register everywhere: admin, portal, widget, help center, emails, status page. Friendly and plain, not stiff, not chatty.
- Possessives after the noun: "innstillingene dine", "teamet ditt", not "dine innstillinger" (allowed only for emphasis).
- The company speaks as **vi** ("Vi har sendt deg en lenke").
- Prefer active voice. "Kunne ikke lagre endringene." is better than "Endringene ble ikke lagret."

## Spelling and grammar

- Moderate, conservative bokmål. Use common gender (-en) for all feminine nouns: "tavlen", "boken", "siden", never "tavla", "boka", "sida". Use -et/-ene as the glossary gives.
- Compounds are one word: "statusside", "tilbakemeldingstavle", "e-postadresse". Use a hyphen only after an acronym, a number, a product name or a placeholder: "API-nøkkel", "KI-agent", "SLA-brudd", "{plan}-planen", "Quackback-kontoen". Never split a compound ("status side" is wrong).
- Adjectives and numbers agree with the noun: "1 nytt innlegg", "2 nye innlegg", "én samtale", "ett innlegg" (accent/spelling only where it means the number one).

## Capitalisation

- Sentence case for everything: titles, buttons, menu items, tabs, column headers. "Ny arbeidsflyt", not "Ny Arbeidsflyt".
- Lower case for days, months, languages and nationalities: "mandag", "desember", "engelsk".
- Product feature names that the glossary marks (Messenger, Copilot, Quackback AI) keep their capitals. Module names as labels start with a capital like any label ("Veikart", "Nyheter"), but are lower case in running text ("veikartet ditt").

## Buttons and labels

- Buttons use the imperative: "Lagre", "Slett innlegg", "Inviter teammedlem", "Prøv igjen".
- Keep short labels short. If Norwegian runs long, choose a shorter word, never abbreviate with a full stop.
- Status chips and states use adjectives or participles: "Åpen", "Lukket", "Utsatt", "Publisert".
- Placeholders in inputs end with "…" when the English does: "Søk i samtaler…".
- Confirmation titles are questions: "Slette innlegget?"; the button repeats the verb: "Slett".

## Punctuation

- Quotes: «guillemets» for quoted words and names in text: «Planlagt». Nested: «… 'inne' …». Keep straight quotes only where the English quotes code or a config value.
- **No em dash and no en dash, ever**, even though Norwegian normally uses an en dash for asides and ranges. Replace with a comma, a colon, a full stop or "til": "9 til 17", "mandag til fredag", "Satt på pause: KI-kvoten er brukt opp".
- Ellipsis is the single character "…", no space before it.
- Colon followed by lower case unless a full sentence or a name follows.
- No space before ? ! : ;. Abbreviations: "f.eks.", "osv.", "bl.a." (with full stops), "e-post".
- "&" from English labels becomes "og": "Plan og fakturering".

## Dates, times and numbers

The app formats dates and numbers with `Intl`, so most values arrive already formatted inside placeholders. When you write them in text:

- Dates: "3. desember 2026", "3. des." (short), "03.12.2026" (numeric). Weekday: "onsdag 3. desember".
- Time: 24-hour with colon, "14:30", "kl. 14:30". Ranges: "14:30 til 16:00".
- Numbers: decimal comma, space as thousands separator: "1 234,5".
- Percent with a space: "{pct} %" (plain space, as the German catalogue does).
- Currency after the amount when you write it: "99 kr"; money placeholders arrive formatted, leave them as is.
- Ordinals: "1.", "2." Ordinal plural has only `other`, so do not use `selectordinal` branches beyond `other`.
- Durations: "5 min", "2 t", "3 d" only when the English abbreviates; otherwise write the words.

## Plurals

- `Intl.PluralRules('nb')` cardinal categories: **one, other**. Every plural message needs both, even when the noun is the same in both ("{count, plural, one {# innlegg} other {# innlegg}}"), because adjectives and verbs may differ: "{count, plural, one {# nytt innlegg} other {# nye innlegg}}".
- `=0` branches from English stay if the English has them.
- Keep every placeholder name, `#`, `<tag>` and `select` branch exactly as in English; translate only the words inside branches.

## Words that stay in English

Never translated: Quackback, Quackback AI, Copilot, Messenger (the product), and third-party names (Slack, Jira, GitHub, Linear, ClickUp, Make, Zapier, ntfy, Stripe, OpenAI, Google, Microsoft and the like), plus code, URLs, file names, keys, HTTP terms and config values.

Same as English on purpose (list these in `SAME_AS_ENGLISH` for nb): SLA, CSAT, API, MCP, SSO, OIDC, SAML, DNS, SPF, DKIM, DMARC, URL, ID, PDF, CSV, JSON, HTML, CSS, npm, Markdown, status, segment, portal, team, widget, webhook, token, lead, claim, Space (ClickUp), Admin.

Translated even though Norwegian often borrows them: feedback (tilbakemelding), AI (KI, except in "Quackback AI"), board (tavle), roadmap (veikart), changelog (Nyheter), spam (søppelpost), workspace (arbeidsområde), email (e-post).

## Other rules

- Names a workspace wrote (boards, statuses, teams, roles, segments) are shown as written and never translated.
- Translate the meaning. Reorder freely so it reads as written in Norwegian; never join fragments in a different order than one ICU message allows.
- Arrows in text (→) stay as in the English.
- Do not translate example values meant to be typed (e.g. `profile.photo`, `https://ntfy.sh/my-topic`); do translate example prose ("f.eks. Bare svar på faktureringsspørsmål").
