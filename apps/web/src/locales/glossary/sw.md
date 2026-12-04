# Swahili (sw) conventions for Quackback

Read with `sw.json` (fixed terms) and `docs/translating.md`. Write standard Swahili
(Kiswahili sanifu) the way Google, Microsoft and East African apps write UI: natural, short,
clear to readers in Tanzania and Kenya, not a word-by-word rendering of the English.

## Register and form of address

- Address the reader in the singular **wewe** form, through verb prefixes and possessives:
  `Umeingia kama {name}`, `akaunti yako`, `Hifadhi mabadiliko`. This is the norm in Swahili
  software. Do not use the plural `ninyi` / `-eni` forms (`Ingieni`) or a stiff `Tafadhali` on
  every line.
- Polite, friendly, not stiff. Drop `yako` when the label is clear without it (`Wasifu`, not
  `Wasifu wako`).
- The workspace team or product speaks as **sisi** (`Tutajibu hapa`, `Tumepokea ujumbe wako`).
- `Tafadhali` only where English says "please", at most once per message.
- Errors: plain and short. "Failed to save the view" = `Imeshindwa kuhifadhi mwonekano`;
  "Could not load X" = `Imeshindwa kupakia X`; "Something went wrong" = `Hitilafu imetokea`;
  "Please try again" = `Tafadhali jaribu tena`.
- Empty states: `Bado hakuna mazungumzo`, `Hakuna matokeo`.
- One register everywhere: admin, portal, widget, help center and emails.

## Capitalisation

- Sentence case for every label, button, heading, tab and menu item: only the first word and
  proper names take a capital (`Hifadhi mabadiliko`, `Mipangilio ya eneo la kazi`).
- Glossary terms are lowercase mid-sentence (`kituo cha usaidizi`, `kikasha`), except names:
  Quackback, Quackback AI, Copilot, Messenger and third-party products (Slack, GitHub, Jira,
  Linear, Google, Microsoft).
- Buttons use the imperative stem: `Hifadhi`, `Futa`, `Ongeza`, `Washa`, `Chapisha`, `Jumuisha`.
- State labels use the perfect `ime-` form: `Imefungwa`, `Imechapishwa`, `Imeahirishwa`.
  When the subject is a known noun, agree with its class (`Mazungumzo yamefungwa`,
  `Machapisho yamefutwa`). In a bare label with no subject, `Ime-` is fine.
- Progress text uses `Ina-`: `Inahifadhi…`, `Inapakia…`, `Inatuma…` (keep the single `…`).

## Grammar notes

- Noun class agreement is the main risk. Adjectives, possessives and verbs agree with the noun:
  `chapisho jipya` / `machapisho mapya`, `kiolezo chako` / `violezo vyako`, `ujumbe mpya`,
  `mazungumzo yako yamefungwa`. Check each sentence against its noun.
- Modifiers follow the noun: "new conversation" = `mazungumzo mapya`, "help center article" =
  `makala ya kituo cha usaidizi`, "AI agent" = `wakala wa AI`. Use the right `-a` of association
  (`wa / ya / la / cha / za / vya`).
- Possessive `'s` becomes `{noun} ya/wa {name}`: "{name}'s vote" = `kura ya {name}`.
- When a placeholder's noun class is unknown (a name a workspace wrote), use phrasing that
  avoids agreement: `Imehifadhiwa: {name}`, or put a known head noun first
  (`Jukwaa {board} limefutwa`).
- Prepositions: `kwa` for people (`Kabidhi kwa {name}`), `kwenye` / `katika` for places
  (`Hamishia kwenye {board}`).
- Split long English sentences when it reads better. Placeholders may move anywhere the word
  order needs.

## Punctuation

- No em dash or en dash. Use a comma, a colon or a new sentence. A range is `1-5` or `1 hadi 5`.
- Quotes: the same marks the English uses (`"…"` or `“…”`).
- Colon and question mark: no space before, one space after (`Kikoa: {domain}`).
- Keep the English pattern of final punctuation: a label without a full stop stays without one;
  a full sentence ends with a full stop.
- Keep `·`, `…`, `/` and `&` as in the English (`&` may become `na` in running text).

## Dates, times and numbers

The app formats `{placeholders}` with Intl `sw`, which gives `1,234,567.5`, `3 Desemba 2026`,
`Alhamisi, 3 Des`, `14:30`, `42%`, `siku 3 zilizopita`, `jana`. Write only the words around them,
and make hand-written text match:

- Dates: `3 Desemba 2026` (day month year, no leading zero). Months: Januari, Februari, Machi,
  Aprili, Mei, Juni, Julai, Agosti, Septemba, Oktoba, Novemba, Desemba. Weekdays: Jumatatu,
  Jumanne, Jumatano, Alhamisi, Ijumaa, Jumamosi, Jumapili.
- "on {date}" = `tarehe {date}`; "at {time}" = `saa {time}`; "{time} UTC" stays `{time} UTC`.
- Time is the 24-hour clock that Intl gives (`14:30`). Never convert to Swahili traditional
  hours in text.
- Numbers: comma for thousands, dot for decimals, as in English (`1,000`, `2.5`).
- Percent with no space: `{pct}%`.
- Counts usually follow the noun: `machapisho {count}`, `siku 3`. `#` inside a plural branch
  follows the noun too: `{count, plural, one {chapisho #} other {machapisho #}}`. Writing the
  number first (`# machapisho`) is also acceptable in tight labels; be consistent within a message.
- Relative time: `sasa hivi`, `dakika {n} zilizopita`, `jana`, `leo`, `kesho`.
- Durations: `sekunde`, `dakika`, `saa`, `siku`, `wiki`, `mwezi / miezi`, `mwaka / miaka`.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, and all product, brand and protocol names;
acronyms (AI, API, SSO, SAML, OIDC, SLA, CSAT, CSV, PDF, URL, DNS, HTML, JSON, MCP, OAuth);
`webhook`, `Markdown`; code, URLs, keys, header names and HTTP methods. Swahili loanwords
spelled the Swahili way are fine and preferred: `akaunti`, `faili`, `tiketi`, `tokeni`,
`dashibodi`, `kategoria`, `ripoti`, `wijeti`, `makro`, `chaneli`. Everything else is Swahili (see
`sw.json`). Do not leave a whole English sentence or label untranslated: the catalogue
tests reject values copied from English.

## Plurals

- `Intl.PluralRules('sw')` has two cardinal categories: **one** and **other**. Write both.
- Swahili changes the noun (and its agreement) between singular and plural, so each branch gets
  its own noun form: `{count, plural, one {chapisho # jipya} other {machapisho # mapya}}`.
  Invariant nouns still need both branches: `{count, plural, one {maoni #} other {maoni #}}`.
  Glossary entries list the plural where it differs.
- Keep exact branches the English has (`=0`, `=1`) with their text translated.
- Keep every `plural` and `select` block, its variable name and every `select` key exactly.
  Translate only the text inside branches. `#` stays.
- en.json has no `selectordinal`. For an ordinal written in text use `-a {n}` with agreement
  (`toleo la 2`, `hatua ya 3`).

## Mechanics

- Never translate placeholder names, `<tag>` names, keys, URLs or code. Keep every tag pair.
- Keep short labels short; Swahili runs about 20-30% longer than English, so prefer the shorter
  natural word.

## From the glossary

- register: wewe (singular "you", the norm in Swahili software)
- note: Fixed term choices. Lowercase entries are lowercased mid-sentence and capitalised at the start of a label. Plurals given where the noun class changes. Standard Swahili (Kiswahili sanifu). See sw.md.
