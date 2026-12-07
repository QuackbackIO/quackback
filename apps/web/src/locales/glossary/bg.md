# Bulgarian (bg) conventions

Read with `bg.json`. The glossary wins on terms; this file wins on style.

## Register and form of address

- Address the reader with the polite plural "вие". Friendly and plain, never bureaucratic.
- Write "вие", "ваш", "вашия" in lowercase on every surface, emails included. Show the register through the verb and drop the pronoun when you can: "Запазихте промените", "Нямате достъп", "Вашият профил".
- Polite plural past participles take the plural form: "Влезли сте като {email}", "Абонирани сте".
- Same register on every surface: admin, portal, widget, help center, emails, status page.
- The workspace speaking to customers is "ние": "Ще ви отговорим скоро."

## Grammar by UI pattern

| Pattern                                               | Form                                                   | Example                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Button, menu command                                  | verbal noun                                            | Save = "Запазване", Add post = "Добавяне на публикация"                    |
| Call to action in running text or a link that invites | polite imperative                                      | Sign in to vote = "Влезте, за да гласувате", Learn more = "Научете повече" |
| Nav item, tab, page title, column header              | noun                                                   | Settings = "Настройки", Monitors = "Монитори"                              |
| Form field label                                      | noun                                                   | Workspace name = "Име на работното пространство"                           |
| Placeholder                                           | noun phrase or imperative, keep the source's ellipsis  | Search posts… = "Търсене на публикации…"                                   |
| Toast (done)                                          | full sentence, past passive                            | Post deleted = "Публикацията е изтрита"                                    |
| Error                                                 | full sentence; "Неуспешно ..." or "... не можа да ..." | Could not save = "Неуспешно запазване."                                    |
| Loading                                               | "Зарежда се..." / "Зареждане на {thing}..."            | Loading changelog... = "Зареждане на новостите..."                         |
| Empty state                                           | "Все още няма ..."                                     | No posts yet = "Все още няма публикации"                                   |
| Confirm question                                      | polite question                                        | Delete this post? = "Да се изтрие ли публикацията?"                        |

- Participles and adjectives agree with the noun (see `g` in the glossary): "Затворен разговор", "Затворена публикация", "Затворено съобщение". Read the key to find the noun when the English label stands alone; with no noun, use the neuter.
- Masculine definite article: full form (-ът, -ят) for the subject, short (-а, -я) everywhere else: "Разговорът е затворен", "Затворете разговора".

## Placeholders and grammar around them

- `{name}`, `{workspace}`, `{board}`, `{title}` cannot take an article or agree with anything. Build the sentence so the value needs neither: "Екипът на {workspace}", "в {board}", "от {name}".
- A person's gender is unknown. With a person value as subject use the aorist, which has no gender: "{name} коментира", "{name} гласува", "{name} затвори разговора". Never "е коментирал(а)".
- Never inflect Quackback, Quackback AI, Messenger or Copilot.
- A quoted title goes in Bulgarian quotes: „{title}“.

## Plurals

`new Intl.PluralRules('bg')` gives `one` and `other`. Every plural needs both.

- Masculine nouns take the count form after a number (the glossary's `count`): "1 разговор", "5 разговора", "2 тикета". Feminine and neuter use the normal plural: "3 публикации", "4 съобщения".
- People after a number: "души" ("5 души"), or "колеги", "потребители" when the noun is named.
- When the noun does not follow the number ("{count} selected"), write a form that reads for both: `{count, plural, one {# избран} other {# избрани}}`.

```
{count, plural, one {# разговор} other {# разговора}}
{count, plural, one {# публикация} other {# публикации}}
{count, plural, one {# глас} other {# гласа}}
```

Use `=0` only where the English has it.

## Capitalisation

- Sentence case everywhere: first word capitalised, the rest lowercase. "Добавяне на нов монитор", never "Добавяне На Нов Монитор".
- Capitals only for proper names: Quackback, Quackback AI, Copilot, Messenger, Slack, GitHub. Module names in running text are lowercase ("в помощния център", "на пътната карта"), except a menu path: "Настройки > Новости".
- Months, weekdays and language names are lowercase: "3 декември", "понеделник", "английски".

## Punctuation

- Quotes: „...“ (low-high) in Bulgarian text. Quote characters that are part of code or a placeholder stay as they are.
- No space before ":", "?", "!" or ";".
- No em or en dashes. Use a comma, a colon or a new sentence. Write ranges in words: "от 9:00 до 17:00", "от 1 до 5". Hyphens only where Bulgarian spelling needs them ("имейл адрес" has none).
- Comma before "че", "който", "когато", "ако", "за да" when they open a clause: "Влезте, за да гласувате".
- Keep the source's ellipsis character: "…" stays "…", "..." stays "...".
- End punctuation follows the source: if the English label has no full stop, the Bulgarian has none.

## Dates, times and numbers in text

- Dates come from `{date}` placeholders, formatted by the app. When text names a date: "3 декември 2026 г.", short "03.12.2026 г.".
- 24-hour clock: "14:30 ч." in running text, "14:30" in tight labels.
- Decimal comma and a space for thousands: "1,5", "12 345". Percent with no space in UI: "99,9%".
- Durations in words: "5 минути", "2 часа", "1 ден", "3 дни", "1 седмица".

## English that stays English

- Product and brand names: Quackback, Quackback AI, Copilot, Messenger, Slack, GitHub, Linear, Jira, Stripe and so on.
- Technical abbreviations: AI, API, MCP, SSO, SAML, OIDC, SLA, CSAT, URL, DNS, CSS, HTML, JSON, CSV, PDF, ID, OAuth, npm, SPF, DKIM. Keep "AI" (never "ИИ").
- Everything else in Cyrillic, using the glossary's word: "имейл", "уиджет", "уебхук", "тикет", "спам". Never Latin-script loanwords such as "feedback", "inbox" or "widget" in running text.
- Never translate placeholder names, tags (`<link>`, `<b>`), keys, code or URLs.
- A value equal to the English (Copilot, Messenger, SLA, CSAT, API, Quackback AI) fails the parity test unless listed in `SAME_AS_ENGLISH`.

## Length

Short labels stay short. Bulgarian runs about 15 to 25 percent longer than English. For buttons and tabs pick the shortest natural form: "Готово" (Done), "Назад" (Back), "Отказ" (Cancel). Drop "вашия" in tight labels when the meaning stays clear.

## From the glossary

- _about: Bulgarian (bg) glossary for Quackback. One entry per sense. g = gender (m, f, n, pl = plural-only). pl = plural. def = definite singular; for masculine nouns the full article (-ът/-ят) is for the subject, the short one (-а/-я) everywhere else. count = the masculine count form used after a number other than 1 ('5 разговора', not '5 разговори'). States (Open, Closed...) agree with the noun the key names. sameAsEnglish = true marks a value equal to the English; flag such keys in your notes for SAME_AS_ENGLISH in the parity test.
