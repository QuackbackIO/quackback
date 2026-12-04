# Urdu (ur) conventions

Read with `glossary.json` (fixed terms) and `src/translating.md`. Glossary terms win over your own preference, in every chunk. Write natural, everyday Pakistani Urdu in Nastaliq-friendly Urdu script, the way Google, Microsoft and WhatsApp write Urdu UI: plain words, common English loanwords in Urdu script, no heavy Persianised literary style.

## Register: "آپ"

- Address the reader as **آپ**, always. Never تم or تو.
- Buttons and menu commands: polite imperative ending in **-یں**: "محفوظ کریں", "حذف کریں", "ساتھی کو مدعو کریں", "دوبارہ کوشش کریں". Not the infinitive ("محفوظ کرنا") and not the bare stem ("کر").
- Very tight tabs and column headers may use the verbal noun: "ترمیم", "تلاش", "پیش منظر".
- Headings, tabs and field labels: nouns. "ترتیبات", "ای میل اطلاعات", "نیا بورڈ".
- The team speaks as **ہم**: "ہم جلد جواب دیں گے".
- Errors: "ویو محفوظ نہیں ہو سکا۔" then "دوبارہ کوشش کریں۔" when the English says try again. States: "محفوظ ہو گیا", "محفوظ ہو رہا ہے…".
- Friendly, not stiff: no "براہِ کرم" on every line (use it only where English says "please"), no "جناب", no exclamation marks unless the English has one.
- Reader's gender is unknown. Avoid verbs that agree with آپ in gender ("آپ شامل ہوئے/ہوئیں"). Use the ergative نے with a transitive verb ("آپ نے ووٹ دیا"), a passive or a noun phrase instead. "Welcome" = "خوش آمدید". "You were mentioned" = "کسی نے آپ کا ذکر کیا".
- Verbs and possessives agree with the noun's gender from the glossary: "پوسٹ شائع ہو گئی" (f.), "بورڈ بن گیا" (m.), "آپ کی ورک اسپیس", "آپ کا اکاؤنٹ".

## Capitalisation

Urdu script has no case. Latin names keep their own case: Quackback, Quackback AI, Copilot, Messenger, GitHub. Do not invent capitals in Urdu.

## Punctuation and spacing

- Full stop **۔** (U+06D4), comma **،** (U+060C), question mark **؟** (U+061F), semicolon **؛** (U+061B). Never the Latin `.` `,` `?` inside Urdu sentences, except in numbers, URLs, code and placeholders.
- Colon: ASCII `:` with no space before it: "اسٹیٹس: {status}".
- Quotes: keep straight double quotes as the English has them: "{postTitle}". No « ». Avoid the ASCII apostrophe `'` entirely (it is an ICU escape).
- Ellipsis: keep exactly as the English writes it (… or ...), with no space before it.
- No em or en dashes. Use ، or : or a new sentence. Ranges: "1 سے 5".
- Keep the English separators `·` where they appear.
- Arrows inside a message are words: write them in reading direction. "Incident history →" = "واقعات کا تاریخچہ ←". "← Back" = "واپس →".
- Mixed Latin and Urdu: a Latin word or placeholder inside an Urdu sentence is fine; do not add Unicode direction marks.

## Numbers and dates

- Numbers and dates arrive formatted through placeholders (`{n, number}`, `{date}`, `{time}`). Keep the placeholder; do not write digits yourself.
- Digits are Western (0-9), as `Intl` formats `ur`: 12,345.5 and `{pct}%`. Never Urdu digits (۰-۹).
- Months are Urdu (جنوری، دسمبر); dates look like "3 دسمبر، 2026".
- Word order is subject, object, verb, and postpositions follow the placeholder: "{name} نے", "{board} میں", "{date} کو", "{date} سے", "{date} تک", "{time} بجے". "Renews {date}" = "{date} کو تجدید ہو گی". "{n} ago" = "{n} پہلے".
- Durations: منٹ، گھنٹے، دن، ہفتے، مہینے. Abbreviate only where the English does ("منٹ" is already short).

## Plurals

- `Intl.PluralRules('ur')` gives **one** and **other**. Write both in every plural; keep any `=0` / `=1` the English has.
- Nouns in `other` take the plural from the glossary: `{count, plural, one {# پوسٹ} other {# پوسٹیں}}`, `{count, plural, one {# گفتگو} other {# گفتگوئیں}}`, `{count, plural, one {# بورڈ} other {# بورڈز}}`.
- Make verbs agree in each branch: `one {# پوسٹ آرکائیو ہوئی} other {# پوسٹیں آرکائیو ہوئیں}`.
- `select` keys (`{form, select, ...}`) stay in English; translate only the branch text.

## Words that stay in English (Latin letters)

Quackback, Quackback AI, Copilot, Messenger, and every brand or provider name (GitHub, Slack, Jira, Linear, Zendesk, Intercom, Freshdesk, Stripe, Google, Microsoft, ntfy, OpenRouter).
Acronyms: AI, SSO, 2FA, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF.
Code, keys, URLs, HTTP header names, CLI commands, env variables, placeholder names and `<tags>` stay exactly as written.

## Loanwords written in Urdu script

Use these as the glossary spells them: پوسٹ، فیڈبیک، روڈ میپ، ان باکس، ٹکٹ، ٹیم، ٹیگ، ورک فلو، ورک اسپیس، ویجیٹ، پورٹل، ای میل، چیٹ، لنک، فائل، اکاؤنٹ، پاس ورڈ، ڈیش بورڈ، رپورٹ، اسپیم، اسٹیٹس، پلان، سیٹ، تھیم، ڈومین. Prefer a native word where the glossary gives one (ترتیبات، گفتگو، ساتھی، مضمون، تبصرہ، اطلاع).

## Product words, a reminder

A feedback **board** is "بورڈ" (not a category). The **changelog** is "اپ ڈیٹس" and one entry is an "اعلان". A **teammate** is a "ساتھی". **Status** is "اسٹیٹس" everywhere, including the status page nav. Write each term exactly as the glossary does, every time, so the vocabulary test sees one word per product part.

## Length

Urdu runs longer than English. Short labels stay short: drop "یہ"/"ایک" and possessives in labels ("نئی پوسٹ", not "ایک نئی پوسٹ"). If a phrase runs long, rephrase rather than abbreviate.

## From the glossary

- register: آپ (aap), polite imperative in -یں
