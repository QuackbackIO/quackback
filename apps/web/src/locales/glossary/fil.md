# Filipino (fil) conventions for Quackback

Read with `glossary.json` (fixed terms) and `../src/translating.md`. Write the everyday
Filipino of Philippine software (Google, Facebook, GCash in Filipino): natural Taglish
where tech words are English loans, Filipino grammar around them. Never deep or archaic
Tagalog coinages (`sulatroniko`, `kompyuter` style), never word-by-word English.

## Register and form of address

- Address the reader as **ikaw / mo / iyo** (`ang iyong account`, `I-save ang iyong mga
pagbabago`). This is the Google and Facebook Filipino norm.
- No `po` / `opo` and no `kayo / ninyo / inyo` as politeness. One register everywhere:
  admin, portal, widget and emails.
- Drop `mo` / `iyong` when the label is clear without it (`Profile`, not `Ang iyong profile`).
- The workspace team or product speaks as **kami** (`Sasagot kami dito`). Never `tayo`.
- Errors: short and plain. "Couldn't save the view" = `Hindi ma-save ang view`;
  "Something went wrong" = `Nagkaproblema`; "Please try again" = `Subukan ulit`.
- Empty states: `Wala pang pag-uusap`, `Walang resulta`.
- "Please" only where the English has it, as `Pakiusap` or the `paki-` prefix
  (`Pakisubukan ulit`), at most once per message.

## Verbs and English loans

- Buttons: imperative. English loan verbs take `I-` or `Mag-` with a hyphen:
  `I-save`, `I-edit`, `I-delete`, `I-publish`, `Mag-sign in`, `Mag-subscribe`.
  Native verbs where Filipino software uses them: `Idagdag`, `Alisin`, `Kanselahin`,
  `Isara`, `Buksan`, `Kopyahin`, `Ibahagi`, `Ipadala`, `Maghanap`. The glossary fixes each.
- States (done): `Na-` / `Naka-` + loan: `Na-save`, `Na-publish`, `Naka-archive`,
  `Naka-assign`, `Naka-pin`.
- Progress: repeat the first syllable, with hyphen: `Sine-save…`, `Naglo-load…`,
  `Ipinapadala…`, `Nagsi-sync…`.
- These hyphens are part of Filipino spelling and are required. They are not the banned
  em or en dash.
- Keep English loans in their English spelling (`email`, `link`, `board`), not
  Filipinised (`imeyl`, `lingk`).

## Markers on placeholders

- Never attach a linker to a placeholder (`{name}ng`, `{count}ng`). Use separate words.
- Person (`{name}`, `{author}`, `{teammate}`): `si {name}`, `ni {name}`, `kay {name}`.
  "{name} replied" = `Sumagot si {name}`; "by {name}" = `ni {name}`.
- Thing or place (`{board}`, `{company}`, `{title}`, `{workspace}`): `ang`, `ng`, `sa`.
  "in {board}" = `sa {board}`; "{workspace}'s portal" = `portal ng {workspace}`.
- If a placeholder may be a person or a team, use `sa` (`I-assign sa {assignee}`).

## Counts and `mga`

- A number takes no linker in UI: `3 post`, `# boto`, `{count} pag-uusap`.
- No `mga` after a number or `ilang`/`lahat ng` counts: `5 komento`, not `5 mga komento`.
- Use `mga` for plurals without a number, and for plural headings: `Mga post`,
  `Mga setting`, `Mga contact`. Lowercase after `Mga` (sentence case).

## Capitalisation

- Sentence case for every label, button, heading, tab and menu item: only the first word
  and proper names take a capital (`I-save ang mga pagbabago`, `Mga setting ng workspace`).
- After a prefix the loan stays lowercase: `I-save`, `Mag-sign in`, `Naka-archive`.
- Glossary terms are lowercase mid-sentence, except Quackback, Quackback AI, Copilot,
  Messenger, and third-party names (Slack, GitHub, Jira, Linear, Google, Microsoft).

## Punctuation

- No em dash or en dash. Use a comma, a colon or a new sentence. Ranges: `1-5` or
  `1 hanggang 5`.
- Quotes: the same marks the English uses (`"…"` or `“…”`).
- Colon and question mark: no space before, one space after (`Domain: {domain}`).
- Keep the English pattern of full stops: a label without one stays without one.
- Keep `…`, `·`, `/` and `&` as in the English. `&` in prose becomes `at`.

## Spelling

- Use `-syon` (`koleksyon`, `reaksyon`, `aksyon`, `imbitasyon`), not `-siyon` or `-cion`.
- `kumpanya`, `kategorya`, `opsyonal`, `priyoridad`, `ideya`.
- Contractions are fine where natural (`'yan`, `'to`) only in portal and widget chat text,
  never in admin labels.

## Dates, times and numbers

- Dates and numbers inside `{placeholders}` are formatted by the app (Intl `fil`); write
  only the words around them.
- By hand in text: `Disyembre 3, 2026` (month day, year, as Intl `fil` writes). Months and
  weekdays capitalised: `Enero`, `Lunes`.
- Time: 12-hour, `2:30 PM`. "at {time}" = `nang {time}`; "on {date}" = `noong {date}`
  (past) or `sa {date}` (future). `{time} UTC` stays.
- Numbers in literal text: comma thousands, dot decimals (`1,000`, `2.5`).
- Percent with no space: `{pct}%`.
- Relative time: `ngayon lang`, `{n} minuto ang nakalipas`, `kahapon`, `ngayong araw`,
  `bukas`. Units: `segundo`, `minuto`, `oras`, `araw`, `linggo`, `buwan`, `taon`.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger and all brand, product and protocol names;
acronyms (AI, API, SSO, SAML, OIDC, SLA, CSAT, CSV, PDF, URL, DNS, HTML, JSON, MCP, OAuth);
code, URLs, keys, header names, HTTP methods. Loanwords fixed in `glossary.json` (post,
board, roadmap, changelog, help center, inbox, ticket, workspace, contact, tag, status,
workflow, macro, snippet, subscriber, monitor, maintenance, email, link, settings via
`Mga setting`, and others). Everything else is Filipino.

Avoid a value that is exactly the English when Filipino has a natural form: write
`Mga ticket`, not `Tickets`. A single loan label identical to English (`Inbox`,
`Roadmap`, `Status`, `Email`) is fine; leave it as is.

## Plurals

- `Intl.PluralRules('fil')` has **one** and **other**, and `one` fires for 0, 1, 2, 3, 5,
  7, 8, 10 and so on (every integer not ending in 4, 6 or 9). So write **both** branches,
  both with `#`, and the same text: nouns do not change after a number.
  `{count, plural, one {# comment} other {# comments}}` =
  `{count, plural, one {# komento} other {# komento}}`.
- Never put singular-only words in `one` (`isang komento`, `1 komento`); it also shows 2 and 3.
- Keep any exact branches the English has (`=0`, `=1`) and translate them:
  `=1 {Isang komento}` is fine there.
- Keep every `plural` and `select` block, its variable and every `select` key exactly.
  `#` stays.

## Mechanics

- Never translate placeholder names, `<tag>` names, keys, URLs or code. Keep every tag pair.
- Filipino runs about 20-40% longer than English. Keep short labels short: drop `ang`,
  `mo` and `mga` where the label is still clear (`Bagong post`, `I-save`).
- Validate each chunk: `bun ../validate.mjs fil <draft.json> <source-chunk.json>`.

## From the glossary

- register: ikaw / mo (no po)
- note: Fixed term choices. Lowercase entries are lowercase mid-sentence and capitalised at the start of a label. Pair with conventions.md.
