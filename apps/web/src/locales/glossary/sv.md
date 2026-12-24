# Swedish (sv) conventions for Quackback

Read with `sv.json` (fixed terms) and `docs/translating.md` (shared rules).
Every translator follows this file so the parts read as one product.

## Register and form of address

- Address the reader with **du** (din, ditt, dina, dig). This is the norm in
  Swedish software. Never "ni" as a polite singular, never impersonal "man"
  when "du" works.
- Tone: friendly, plain and direct, like a helpful colleague. Not stiff
  ("Vänligen ...", "Var god ..."), not chummy. Drop "please" in most cases:
  "Please try again" = "Försök igen".
- The product speaks as "vi" only where English says "we".
- Gender neutral for people: "teammedlemmen", "personen", "kunden"; when a
  pronoun is unavoidable use "hen" or rephrase. Never "han/hon".

## Capitalisation

- Sentence case everywhere: only the first word and proper names get a
  capital. "Skapa ny tavla", not "Skapa Ny Tavla".
- Buttons and menu items use the imperative: "Spara", "Ta bort", "Bjud in
  teammedlemmar". Status labels use adjectives or participles: "Öppen",
  "Publicerad", "Uppskjuten".
- Days, months and languages are lower case: "måndag", "december", "svenska".
- Product parts named as sections take a capital only when used as a label
  or name: "Nyheter", "Hjälpcenter", "Färdplan", "Messenger". In running text:
  "i hjälpcentret", "på färdplanen", but always "Nyheter" (it is a name).

## Grammar notes

- Compounds are written as one word: "API-nyckel", "e-postadress",
  "supportärende", "inloggningslänk". Never split compounds ("särskrivning").
  Hyphenate after an abbreviation, a number or a placeholder:
  "AI-agent", "SLA-policy", "CSV-fil", "{provider}-konto".
- A placeholder that holds a noun cannot take a Swedish suffix. Rephrase
  instead of writing "{name}s" for genitive when the name may end in s:
  "inlägget från {name}" or "{name}s inlägg" only when it reads naturally.
- Short labels stay short: "Ej tilldelad", not "Inte tilldelad till någon".
- Lists of choices or empty states: "Inga konversationer än", "Inga träffar".

## Punctuation and spacing

- Quotation marks: ”…” (the same closing mark on both sides), inner ’…’.
  Not „…“ or "…". Example: Kategorin ”Allmänt”.
- Colon: no space before, one after. "Status: {status}".
- Ellipsis: one character "…", no space before: "Läser in…", "Sparar…".
- Percent: space before %, ideally non-breaking: "{pct} %".
- No em or en dashes at all. Use a comma, a colon or a new sentence. For a
  range write "{start} till {end}", never a dash between them.
- No exclamation marks except in a real greeting or celebration ("Välkommen!").
- "&" is fine in short labels (as in English sources); spell out "och" in
  sentences.
- Keep the punctuation at the end of a string as in the English: a full stop
  only where English has one.

## Dates, times and numbers in text

- Dates and numbers are formatted by the app in the page's language; only
  write them by hand when a string needs a literal example.
- Dates: "3 december 2026", short "3 dec. 2026", numeric ISO "2026-12-03".
  No ordinal ("3:e") in UI text.
- Times: 24-hour clock with colon, "14:30". "kl. 14:30" in sentences.
- Numbers: decimal comma "2,5", thousands separated by a space "10 000".
- Durations: "5 min", "2 tim", "3 dagar"; written out in sentences:
  "om 5 minuter", "för 3 dagar sedan".
- Weekdays and months are lower case.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, AI, API, SSO, IdP, SLA, CSAT,
CSV, URL, DNS, OAuth, OIDC, SAML, MCP, npm, webhook, token, widget, feedback,
lead, Slack, GitHub, Linear, Jira and every other integration or brand name.
Placeholders, keys, code, URLs and example addresses keep their English form
(example email may become "namn@foretag.se").
Everything else is translated (see the glossary). "Changelog" is "Nyheter",
"roadmap" is "färdplan", "board" is "tavla".

## ICU messages and plurals

- Swedish has two plural categories: **one** and **other** (cardinal and
  ordinal). Every plural must have both, and no others
  (zero, two, few, many are not used; drop them if the English has them and
  keep any `=0` / `=1` exact matches as they are).
- Example: `{count, plural, one {# konversation} other {# konversationer}}`.
- Neuter and common gender agree with the noun: "1 nytt inlägg" / "1 ny
  kommentar"; "# nya inlägg".
- Keep every placeholder name, `<tag>` and plural/select structure exactly.
  Translate the text inside each branch, never the select keys
  (`Assigned {…}` stays `Assigned`, only the branch text changes).
- Word order may change around a placeholder; never glue sentence pieces.
- When a select switches on a word that changes Swedish agreement, translate
  each branch fully rather than reusing a shared fragment.
