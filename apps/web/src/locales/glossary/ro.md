# Romanian (ro) conventions

Read with `ro.json`. The glossary wins on terms; this file wins on style.

## Register and form of address

- Address the reader with the polite plural ("dumneavoastră"), as Romanian software usually does. Friendly and plain, never stiff.
- Show it through the verb, not the pronoun: "Salvați", "Ați votat", "Nu aveți acces". Write the possessive as "dvs." only when needed: "contul dvs.", "spațiul dvs. de lucru". Avoid "dumneavoastră" in full in short UI.
- Same register on every surface: admin, portal, widget, help center, emails, status page.
- "We" (the workspace team speaking to customers) is first person plural: "Vă vom răspunde în curând."

## Grammar by UI pattern

| Pattern                                  | Form                                                  | Example                                           |
| ---------------------------------------- | ----------------------------------------------------- | ------------------------------------------------- |
| Button, menu command                     | imperative, polite plural                             | Save = "Salvați", Add post = "Adăugați o postare" |
| Nav item, tab, page title, column header | noun                                                  | Settings = "Setări", Monitors = "Monitoare"       |
| Form field label                         | noun                                                  | Workspace name = "Numele spațiului de lucru"      |
| Placeholder                              | imperative or noun phrase, with the source's ellipsis | Search posts… = "Căutați postări…"                |
| Toast (done)                             | past participle or full sentence                      | Post deleted = "Postarea a fost ștearsă"          |
| Error                                    | full sentence; "Nu s-a putut ..." for "Could not ..." | Could not save = "Nu s-a putut salva."            |
| Loading                                  | "Se încarcă..." / "Se încarcă {thing}..."             | Loading changelog... = "Se încarcă noutățile..."  |
| Empty state                              | "Nu există încă ..." / "Încă nu aveți ..."            | No posts yet = "Nu există încă postări"           |
| Confirm question                         | polite question                                       | Delete this post? = "Ștergeți această postare?"   |

- Participles and adjectives agree with the noun (see `g` in the glossary): "Conversație închisă", "Tichet închis", "Postare ștearsă". Read the key to find the noun when the English label stands alone.

## Placeholders and grammar around them

- `{name}`, `{workspace}`, `{board}` and other values cannot take Romanian case endings or articles. Build the sentence so the value stays in the nominative or after a preposition: "Echipa {workspace}" (not "{workspace}-ului"), "pentru {name}", "în {board}".
- Never inflect Quackback or Quackback AI. Use "în Quackback", "Quackback AI a răspuns".
- `#` and `{count}` sit before the noun: "# postări".

## Plurals

`new Intl.PluralRules('ro')` gives `one`, `few`, `other`. Every plural needs all three.

- `one`: exactly 1.
- `few`: 0, 2 to 19, and any number ending in 01 to 19 (101, 119), plus decimals (1,5).
- `other`: 20 and up whose last two digits are 00 or 20 to 99 (20, 21, 100, 120). Romanian puts "de" between these numbers and the noun.

```
{count, plural, one {# postare} few {# postări} other {# de postări}}
{count, plural, one {# conversație deschisă} few {# conversații deschise} other {# de conversații deschise}}
```

Use `=0` only where the English has it. When the noun is not right after the number ("{count} selected"), rephrase so it reads in all three: `{count, plural, one {# selectată} few {# selectate} other {# selectate}}`.

## Capitalisation

- Sentence case everywhere: first word capitalised, the rest lowercase. "Adăugați un monitor nou", not "Adăugați Un Monitor Nou".
- Capitals only for proper names: Quackback, Quackback AI, Copilot, Messenger, Slack, GitHub. Module names in running text are lowercase ("în centrul de ajutor", "pe foaia de parcurs"), except a reference to a menu path: "Setări > Noutăți".
- Months, weekdays and language names are lowercase: "3 decembrie", "luni", "engleză".

## Punctuation

- Diacritics: always comma-below ș ț Ș Ț (U+0219, U+021B), never the cedilla forms (U+015F, U+0163). Always write ă â î.
- Quotes: „...” (low-high) in Romanian text. Keep quote characters that are part of a placeholder or code as they are.
- No space before ":", "?", "!" or ";" (unlike French).
- No em or en dashes. Use a comma, a colon, or a new sentence. The hyphen in "e-mail", "SLA-uri", "AI-ul", "dați-ne" stays.
- Keep the source's ellipsis character: "…" stays "…", "..." stays "...".
- End punctuation follows the source: if the English label has no full stop, the Romanian has none.

## Dates, times and numbers in text

- Dates come from `{date}` placeholders, formatted by the app. When text names a date: "3 decembrie 2026", short "03.12.2026". 24-hour clock: "14:30".
- Decimal comma and dot (or space) for thousands: "1,5", "1.250". Percent with no space in UI: "99,9%".
- Durations in words: "5 minute", "2 ore", "o zi", "3 zile".

## English that stays English

- Product and brand names: Quackback, Quackback AI, Copilot, Messenger, Slack, GitHub, Linear, Jira, Stripe and so on.
- Technical terms: API, MCP, SSO, SAML, OIDC, SLA, CSAT, URL, DNS, CSS, HTML, JSON, CSV, PDF, webhook, ID, npm, OAuth.
- Loanwords Romanian uses as its own (inflect them with a hyphen after an acronym, directly after a word): feedback ("feedbackul"), inbox ("inboxul"), widget ("widgetul"), link ("linkul"), e-mail, spam, AI ("AI-ul"), upgrade.
- Never translate placeholder names, tags (`<link>`, `<b>`), keys, code or URLs.
- A one-word value equal to the English (Feedback, Inbox, Segment, Incident, Monitor, Portal, Widget, Online, Copilot, Messenger) fails the parity test unless listed in `SAME_AS_ENGLISH`. List each such key in your part's notes.

## Length

Short labels stay short. Romanian runs about 20 to 30 percent longer than English. For buttons and tabs pick the shorter natural form: "Gata" (Done), "Înapoi" (Back), "Setări" (Settings). Drop "dvs." and articles in tight labels when the meaning stays clear.
