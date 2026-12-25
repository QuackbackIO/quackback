# Persian (fa) conventions

Read with the glossary (`fa.json`). Glossary terms win over your own preference, everywhere. Persian reads right to left; write the text in natural Persian order and let the page handle direction.

## Register: "شما"

- Address the reader as **شما** with plural verb forms, as Google, Microsoft and Persian banking and SaaS apps do: "تغییرات را ذخیره کنید", "فضای کاری شما", "دوباره امتحان کنید". Never "تو".
- Polite and friendly, not stiff or bureaucratic. Avoid heavy Arabic-origin officialese ("خواهشمند است", "مقتضی است") and avoid slang or spoken forms ("میشه", "نمیتونی"). Write standard written Persian.
- No exclamation marks unless the English has one.
- Buttons and menu commands: a short verbal noun, the Persian UI norm: "ذخیره", "حذف", "ویرایش", "دعوت از هم‌تیمی", "ایجاد پست", "ورود". Not a full sentence imperative ("ذخیره کنید") on a button.
- Instructions inside sentences, hints and empty states: plural imperative: "یک تابلو بسازید", "برای شروع، پستی بنویسید".
- Headings, tabs and field labels: nouns. "تنظیمات", "اعلان‌های ایمیلی".
- "Couldn't save the view" errors: "ذخیره نما ممکن نشد." or "نما ذخیره نشد." Add "دوباره امتحان کنید." when the English says try again.
- Confirm questions: "این پست حذف شود؟" (passive subjunctive), not "آیا مطمئن هستید که...؟" unless the English asks that.
- Persian has no grammatical gender; no agreement worries.

## Capitalisation

- Persian has no letter case. Keep Latin names exactly as cased: Quackback, Quackback AI, Copilot, Messenger, GitHub, SSO.

## Script and spelling

- Use Persian letters only: ی (U+06CC) and ک (U+06A9), never Arabic ي or ك. Use ه / ة only as Persian spells the word.
- Use the zero-width non-joiner (نیم‌فاصله, U+200C) where Persian requires it: می‌, نمی‌, ها after a word (پست‌ها, گفت‌وگوها), ‌ای / ‌اید / ‌ام endings (رأی داده‌اید), compound words (هم‌تیمی، منتشرشده، پیش‌نویس). Never a plain space and never joined letters there.
- Fixed spellings: گفت‌وگو, جست‌وجو, هوش مصنوعی, ایمیل, لینک.
- Ezafe: do not write it after a silent ه ("صفحه وضعیت", not "صفحه‌ی وضعیت"); write ی after ا and و ("تابلوی {board}", "فضای کاری").

## Punctuation

- Persian comma ، (U+060C), question mark ؟ (U+061F), semicolon ؛ (U+061B). Full stop and colon are the normal . and :.
- No space before any punctuation mark; one space after.
- Quotes: guillemets «...» around titles and quoted text, including placeholders: «{postTitle}». Replace the English straight or curly quotes with « » when they quote words. Keep quotes that are code exactly.
- Keep ellipsis characters exactly as the English writes them (… or ...).
- No em or en dashes. Use the Persian comma, a colon, parentheses or a new sentence.
- Keep the English separators `·` and `/` where they appear.
- ICU: an apostrophe ' is an escape character next to `{`, `}` or `#`. Persian rarely needs one; never put ' beside a placeholder.

## Numbers and dates

- Numbers and dates arrive formatted through placeholders. The app pins Latin digits (0-9) and the Gregorian calendar in every language, so Persian gets e.g. "12 دسامبر 2026", never Persian digits or the Solar Hijri calendar. Keep each placeholder and its format (`{n, number}`, `{date}`, `#`). Do not write month names or a calendar yourself.
- Digits you write in text yourself: Latin digits 0-9 (e.g. "24 ساعت"), so they match the formatted numbers. Never write Persian digits ۰۱۲۳۴۵۶۷۸۹ (a catalogue test fails on them).
- Percent: Latin sign after the placeholder, no space: `{pct}%`. Thousands separator "," and decimal "." when writing numbers by hand.
- Around dates: "در {date}", "از {date}", "تا {date}", "ساعت {time}". "Renews {date}" = "تمدید در {date}". "{time} ago" = "{time} پیش". "in {time}" = "{time} دیگر".
- Durations: دقیقه، ساعت، روز، هفته. Abbreviate only where the English abbreviates, then with the full short word ("5 دقیقه" stays readable; "د" is not an abbreviation).

## Plurals

- `Intl.PluralRules('fa')` gives **one** and **other**. Write both in every plural; keep any `=0` / `=1` the English has.
- **In fa, `one` covers 0 and 1.** So the `one` branch must always use `#`, never a literal "1", "یک" or a singular phrase like "A post". If the English `one` says "1 vote" or "One post", write `one {# رأی}`. Put "یک" only in an `=1` branch.
- A noun after a number stays singular in Persian: `{count, plural, one {# پست} other {# پست}}`, `{count, plural, one {# گفت‌وگو} other {# گفت‌وگو}}`. Never "# پست‌ها". Both branches are usually identical; that is correct.
- The verb after a counted noun is singular too: "# پست منتشر شد".
- `select` branches: keep every key exactly. `selectordinal` in fa has only `other`; write it as `#م` (e.g. "3م"), keeping the English branches.

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, and every brand or provider name (GitHub, Slack, Jira, Linear, Stripe, Google, Microsoft, ntfy, OpenRouter).
Acronyms in Latin letters: SSO, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF, OIDC `claim`.
Persian loanwords written in Persian letters (not Latin): پست، تیکت، ویجت، پورتال، لینک، فایل، ایمیل، چت، فیلتر، داشبورد، وب‌هوک، پلن، آنلاین، آواتار، لانچر، سگمنت.
Code, keys, URLs, HTTP header names, CLI commands, env variables, placeholder names and `<tags>` stay exactly as written. A Latin word inside a Persian sentence needs no special marks; leave spacing normal.

## Arrows

An arrow inside a message is part of the words: write it the way Persian reads, so English → becomes ←, and "Back" arrows point →.

## Product words, a reminder

A feedback **board** is "تابلو". The **changelog** is "تازه‌ها" and one entry is an "اطلاعیه". The **help center** is "مرکز راهنما". **AI** is "هوش مصنوعی" except inside the name Quackback AI. A **teammate** is a "هم‌تیمی". The **workspace** is the "فضای کاری". A **conversation** is "گفت‌وگو". Write each term exactly as the glossary does, every time, so the vocabulary test sees one word per product part.

## Length

Short UI labels stay short: a two-word English button is a one- to three-word Persian button. Drop "یک" and other fillers in labels ("پست جدید", not "یک پست جدید"). If Persian runs long, rephrase rather than abbreviate.

## From the glossary

- register: شما (formal plural)
