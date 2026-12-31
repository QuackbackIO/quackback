# Mongolian, Cyrillic (mn) conventions

Read with `mn.json` in this folder. Glossary terms are fixed: use them.

## Register and form of address

- **Polite "та" everywhere** (admin, portal, widget, help center, emails), the norm in Mongolian software. Lowercase "та", "таны", "танд" inside a sentence; capital only at the start. Never "чи".
- Leave the pronoun out where it is clear: "Имэйлээ оруулна уу", not "Та имэйлээ оруулна уу". Use the reflexive possessive (-аа/-ээ/-оо/-өө) for "your": "Нууц үгээ солих".
- Requests and instructions: polite imperative "-на уу / -нэ үү / -но уу / -нө үү": "Дахин оролдоно уу.", "Имэйл хаягаа оруулна уу." No extra "гуйя".
- The product and team speak as "бид": "Бид танд холбоос илгээлээ."
- Friendly and plain, not stiff: short sentences, everyday words, no bureaucratic phrasing ("...-ыг үүгээр мэдэгдье" is wrong).

## Buttons, menus, labels

- **Sentence case**: capital only on the first word and proper names. "Санал нэмэх", never "Санал Нэмэх". Months, weekdays and language names are lowercase ("12-р сар", "даваа", "монгол хэл").
- **Buttons and menu items use the "-х" verbal noun** (the Mongolian UI norm): "Хадгалах", "Цуцлах", "Устгах", "Засах", "Нэвтрэх", "Шошго нэмэх", "Холбоос хуулах".
- Section titles and tabs use nouns: "Тохиргоо", "Мэдэгдэл", "Төлбөр тооцоо".
- Progress states: "-ж/-ч байна…": "Хадгалж байна…", "Ачаалж байна…", "Илгээж байна…".
- Done states and toasts: past participle or short sentence: "Хадгалсан", "Хуулсан", "Санал устгагдлаа.", "Шошгыг хадгалж чадсангүй."
- Errors: "...-ж чадсангүй" (+ "Дахин оролдоно уу." if useful): "Харилцан яриаг ачаалж чадсангүй."
- Empty states: "Одоогоор санал алга", "Юу ч олдсонгүй".
- Confirm dialogs: "Саналыг устгах уу?" / "Энэ саналыг устгахдаа итгэлтэй байна уу?"
- Short labels stay short. If Mongolian runs long, drop words; never invent abbreviations.

## Placeholders and case suffixes (most important Mongolian rule)

Mongolian case suffixes follow vowel harmony and the final letter of the word, which is unknown for a placeholder value.

- **Never attach a suffix to a placeholder** ("{name}-д", "{board}-ын" are wrong). Put a glossary noun after it that takes the suffix: "{board} самбарт", "{workspace} ажлын орчинд", "{status} төлөв рүү", "{name} хэрэглэгчийн".
- Or use a colon frame: "Төлөв: {status}", "Самбар: {board}", "Хариуцагч: {name}".
- A person placeholder as subject needs no suffix: "{name} сэтгэгдэл бичлээ".
- Quoted titles: "«{postTitle}» саналыг {newStatus} төлөвт шилжүүллээ".
- Numbers: "{count} санал" is fine (nouns after numbers stay singular). Dates: "{date} хүртэл", "{date}-с" is wrong, use "{date} өдрөөс" or "Эхлэх: {date}".
- Brand names (Quackback, Slack, GitHub): prefer postpositions or a following noun ("Slack дээр", "GitHub бүртгэл", "Quackback платформд"). If a suffix is unavoidable, join it with a hyphen ("GitHub-ийн").

## Plurals

- CLDR categories for Mongolian: **one, other**. Give both in every plural.
- Nouns after a number stay singular, so both branches are usually the same: `{count, plural, one {# санал} other {# санал}}`. Use plural suffixes (-ууд, -үүд, -нууд, -чууд, -ид) only without a number ("Саналууд").
- Keep `=0`, `=1` and other exact branches the English has, and keep `select` and `selectordinal` structures exactly (selectordinal: "#-р" or "#-р байр", only `other` needed, keep the English categories).

## Punctuation and spacing

- Quotation marks: «ингэж». Nested: „ингэж“. Never straight quotes in visible text.
- No em or en dashes. Use a comma, a colon or a new sentence. Ranges in words: "9:00 цагаас 17:00 цаг хүртэл", "1-ээс 5 хүртэл".
- No space before ":", "?", "!", ";". One space after.
- Ellipsis: one character "…", no space before: "Хайх…".
- Hyphen joins a suffix to digits and Latin abbreviations: "2026 оны", "3-р", "API-н", "URL-ыг". Keep these few; rephrase if unsure of the suffix.

## Dates, times, numbers

- The app formats dates. When a date is written in text: "2026 оны 12-р сарын 3", short "2026.12.03".
- Time: 24-hour clock, "14:30". Time zones as in English ("UTC").
- Numbers: CLDR mn: thousands with a comma, decimal point: "1,234.5".
- Percent without a space: "50%", "{pct}%".
- Currency as the app formats it; in text keep the source ("10 USD").
- Relative time: "3 өдрийн өмнө", "5 минутын дараа", "дөнгөж сая". Days are "хоног" for durations ("30 хоног"), "өдөр" for calendar days.

## Stays in English (Latin script)

Quackback, Quackback AI, Copilot, Messenger (the chat surface) and all brand names (Slack, GitHub, HubSpot, Stripe, Google…). Abbreviations: AI, API, SLA, CSAT, SSO, OAuth, URL, CSV, PDF, JSON, HTML, Markdown, DNS, npm, webhook. Common IT loanwords are written in Cyrillic: виджет, бот, спам, лид, макро, токен, домэйн, профайл, сегмент, монитор, имэйл. Code, keys, URLs, placeholder names and example email domains are never translated; translate example names and local parts ("Jane Doe" → "Болд Бат", "visitor@example.com" → "zochin@example.com").

## Workspace-written names

Statuses, boards, teams and roles that a workspace named are shown as written. Example default names in English text (like a category called "General") stay in English inside «» quotes.

## From the glossary

- note: Use these exactly, in labels and in running text. Lowercase in running text except names marked capitalised. Add case suffixes to these nouns as normal Mongolian, never to placeholders. Address the reader with та; see the conventions above.
