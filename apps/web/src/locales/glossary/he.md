# Hebrew (he) conventions for Quackback

Read with the glossary (`he.json`). Use the glossary term for every product concept. When it gives one, take its plural and gender too.

## Register and form of address

Use a friendly, plain tone, as in modern Israeli apps. Write naturally. Avoid formal or bureaucratic Hebrew, and do not translate word for word.

- **Buttons, menu items, tabs and short labels** use the action noun (שם פעולה): שמירה, ביטול, מחיקה, עריכה, הוספת תגית, ייצוא ל-CSV. Never an imperative on a button.
- **Sentences addressed to the reader** use the second person plural, which reads as gender neutral: בחרו, נסו שוב, תוכלו, שלכם, לכם, אתכם. Use it in every surface: admin, portal, widget and emails.
  - "Your workspace" becomes סביבת העבודה שלכם. "You can" becomes אפשר or תוכלו.
  - Never use the masculine or feminine singular for the reader. Never use slash or dot forms (בחר/י, תוכל.י).
  - An impersonal form is fine where it reads better: אפשר לשנות זאת בכל עת, יש להזין כתובת אימייל.
- **A third person of unknown gender** (`{name}` and similar):
  - Prefer a noun phrase: "{name} mentioned you" becomes אזכור חדש מאת {name}, and "{name} replied" becomes תשובה חדשה מ-{name}.
  - When a verb is unavoidable, use the masculine singular, the standard default: {name} הזכיר אתכם.
  - For several people, use the masculine plural.
- **We / the product** speaks in the first person plural only when the English uses "we": לא הצלחנו לשמור.
- **Status adjectives agree with the noun they describe.** Read the key to find the noun. `admin.inbox...status.open` is a conversation, so it is פתוחה. A post status is פתוח. An incident is נפתרה.

## Capitalisation

Hebrew has no letter case, so title case and sentence case do not apply. Latin words keep their own casing: Quackback, API, Messenger.

Labels, buttons, headings and menu items take no final period. Full sentences, and descriptions made of sentences, end with a period, as in the English.

## Punctuation

- **Commas, colons, question marks, exclamation marks and full stops** are the ASCII characters, with no space before them and one space after. Write `?`, not `؟`.
- **No em or en dashes** (U+2014, U+2013). Use a comma, a colon or a new sentence. A hyphen (-) is used only to attach a prefix (see below) and in compounds.
- **Quotes around names and quoted text** use ASCII double quotes: "{name}", "{post}". Escape them in JSON as `\"`. Do not use «», „“ or curly quotes.
- **Geresh and gershayim:** use the Hebrew marks, never ASCII quotes.
  - Geresh ׳ (U+05F3) goes in loanword sounds: וידג׳ט, צ׳אט, פיצ׳ר.
  - Gershayim ״ (U+05F4) goes in acronyms: ש״ח, צה״ל. (Email is אימייל, not דוא״ל.)
  - The ASCII apostrophe `'` is an escape character in ICU, so do not use it in Hebrew text.
- **Ellipsis:** keep `…` wherever the English has it, and do not add new ones.
- **Arrows:** a text arrow reverses. → becomes ←, and the same goes for "View all →" and `{from} → {to}`, which becomes `{from} ← {to}`. Menu paths use ← too: הגדרות ← שיחות.
- **No direction control characters** (RLM, LRM, isolates) and no niqqud.

## Prefixes before Latin text, numbers and placeholders

The prefixes ה, ו, ב, ל, מ, ש and כ join Hebrew words directly. Before Latin letters, digits or a `{placeholder}`, add a hyphen:

- ב-Quackback, ל-Slack, ה-API, מ-{count}, ב-{workspace}, ו-Copilot

Never join a prefix straight to a placeholder or a Latin word (וCopilot, ב{name}).

The definite article ה cannot go on a placeholder. Rephrase instead: "the {name} board" becomes הלוח {name}.

## Dates, times and numbers

- The code formats dates, numbers and money (`LocalDate`, `useFormatNumber`). Do not reformat placeholder values.
- When the text itself carries a date or number, write it the Hebrew way:
  - Dates: 3 בדצמבר 2026, 3.12.2026 in tables.
  - Time: 24-hour, 14:30.
  - Western digits, with a comma for thousands: 1,234.
  - Percent: 50%.
- Durations take the dual (see Plurals): יומיים, שעתיים, שבועיים.
- Keep word order natural. A placeholder number may come before or after its noun as Hebrew needs.

## What stays in English

- **Names:** Quackback, Quackback AI, Copilot, Messenger (the product surface).
- **Plan names:** Free, Pro, Business and others.
- **Integration and brand names:** Slack, GitHub, Jira, Google Tag Manager and so on.
- **Acronyms and technical tokens:** AI, API, URL, SLA, CSV, SSO, DNS, OAuth, OIDC, IdP, MCP, JSON, HTML, CSS, CSAT, ID, PDF, RSS, Markdown, Webhook.
- **Things never touched:** placeholder names, `<tags>`, code, keyboard keys (Cmd, Enter), URLs, email addresses, sample code and keys.

When a whole label is a name kept in English (Copilot, Messenger, Webhooks, a plan name), the catalogue check reports it as "identical to English". That is expected. Do not transliterate it to silence the check.

Translate everything else, including words Arabic left in English in places, such as Support (תמיכה), Settings (הגדרות) and General (כללי). Menu paths in sentences use the labels the glossary pins (Settings > Conversations and the rest), with ← between them. For a label the glossary does not pin, translate it the way its own nav key is translated, as a short noun.

## Plurals (Intl.PluralRules("he"): one, two, other)

Every `plural` needs `one`, `two` and `other`. Keep any `=0` branch the English has, but still give all three categories. The validator does not check this when an `=N` branch exists, so check it yourself.

- **`one`:** write the number as a word after the noun, with no `#`: פוסט אחד, שיחה אחת.
- **`two`:**
  - Use the dual when the noun has one: יומיים, שעתיים, שבועיים, חודשיים, שנתיים, פעמיים.
  - Otherwise write שני (masculine) or שתי (feminine): שני פוסטים, שתי שיחות.
  - Where a digit must show (badges, counters), `# שיחות` is fine.
- **`other`:** `#` followed by the plural noun: # שיחות.

```
{count, plural, one {שיחה אחת} two {שתי שיחות} other {# שיחות}}
{count, plural, one {פוסט אחד} two {שני פוסטים} other {# פוסטים}}
{days, plural, one {יום אחד} two {יומיים} other {# ימים}}
```

Verbs and adjectives inside a branch agree in number and gender, for example: `one {פוסט אחד מוסתר} two {שני פוסטים מוסתרים} other {# פוסטים מוסתרים}`.

Keep every `select` key and every placeholder exactly as in the English.

## Length

Short UI labels stay short: one or two words where the English has one or two. Hebrew is usually shorter than English, so keep it that way. Do not expand a label into a sentence.

## From the glossary

- readme: One Hebrew term per product concept. he = singular (or the label form), plural = plural form, g = grammatical gender (m/f, for agreeing adjectives and verbs), note = usage. Use these exactly, with prefixes as needed (ה, ב, ל, מ, ו, ש). Read this file first.
