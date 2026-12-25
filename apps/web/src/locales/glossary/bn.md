# Bengali (bn) conventions

Read with the glossary (`bn.json`). Glossary terms win over your own preference, everywhere. Standard Bengali as written in Bangladesh and West Bengal, the way Google and Microsoft write their Bengali UI.

## Register: "আপনি"

- Address the reader as **আপনি** with its verb forms (আপনার, করুন, দিন, পারবেন), everywhere: admin, portal, widget, emails. Never তুমি or তুই.
- Friendly and plain, not stiff. Avoid heavy Sanskritised words (সাধু ভাষা); write চলিত ভাষা. No "প্রিয় ব্যবহারকারী", no exclamation marks unless the English has one.
- Buttons and menu commands: polite imperative, object first, verb last: "সংরক্ষণ করুন", "পোস্ট মুছুন", "সহকর্মীকে আমন্ত্রণ জানান", "সাইন ইন করুন". Very short toolbar labels may use the bare noun ("সম্পাদনা", "ফিল্টার") when the English is one word and space is tight.
- Headings, tabs, field labels: nouns. "সেটিংস", "ইমেল বিজ্ঞপ্তি".
- Confirm questions: "পোস্ট মুছবেন?", "পরিবর্তনগুলো বাতিল করবেন?".
- Errors: "ভিউ সংরক্ষণ করা যায়নি।" then "আবার চেষ্টা করুন।" when the English says try again. Success: "সংরক্ষণ করা হয়েছে।"
- Bengali has no grammatical gender, so "You were mentioned" = "আপনাকে উল্লেখ করা হয়েছে" works for everyone.
- Word order is subject, object, verb. Rebuild the sentence around placeholders; do not keep the English order.

## Capitalisation

- Bengali script has no case. Latin words kept in Latin (Quackback, Copilot, Messenger, AI, SSO, brand names) keep the English capitals.
- Do not add Latin words just to imitate English Title Case.

## Punctuation

- End a full sentence with the দাঁড়ি **।** (U+0964), not a period. Labels, buttons and headings get no end mark, as in the English. A period inside a URL, file name, code or number stays a period.
- `?`, `!`, `:`, `,` as in English, with no space before and one space after.
- Quotes: straight double quotes as in the English source, "{postTitle}". No ‘ ’ or « ».
- Keep ellipsis characters exactly as the English writes them (… or ...).
- No em or en dashes. Use a comma, a colon, parentheses or a new sentence. A plain hyphen is fine inside a word ("{plan}-এ").
- Case endings on a placeholder or Latin word take a hyphen: "{name}-এর", "{board}-এ", "Slack-এ", "{date}-এ". Prefer a noun in between when it reads better: "{board} বোর্ডে", "{name} নামের পরিচিতি".
- An apostrophe before `{`, `}` or `#` is an ICU escape; Bengali rarely needs one, so do not write one.
- Keep the English separators `·` where they appear.

## Numbers and dates

- Numbers, dates and times arrive formatted through placeholders. The app pins Latin digits (0-9) and the Gregorian calendar in every language, so Bengali gets e.g. "3 ডিসেম্বর, 2026" and "12,34,567", never Bengali digits. Keep the placeholder and its format (`{n, number}`, `{date}`); never write the number yourself.
- If the English has a literal number in the text ("up to 5 files"), write it in Latin digits (5) so it matches the formatted numbers. Never write Bengali digits ০১২৩৪৫৬৭৮৯ (a catalogue test fails on them).
- Counting: things take the classifier **টি** joined to the number: "#টি পোস্ট", "{count}টি কথোপকথন". People take **জন** with a space: "# জন সদস্য", "{count} জন সহকর্মী". Nouns stay singular after a number (no -গুলো/-রা).
- Around a date: "{date}-এ", "{date} থেকে", "{date}-এর মধ্যে", "{time}-এ". "Renews {date}" = "{date}-এ নবায়ন হবে". "{n} ago" = "{n} আগে". "in {n}" = "{n} পরে".
- Durations: মিনিট, ঘণ্টা, দিন, সপ্তাহ, মাস. Abbreviate (মি., ঘ.) only where the English abbreviates.
- Percent: `{pct}%`, no space.

## Plurals

- `Intl.PluralRules('bn')` gives **one** and **other**. Write both in every plural; keep any `=0` / `=1` the English has.
- `one` covers 0 and 1, so a `one` branch must read right for 0 too; when the English has `=0`, keep that branch.
- Bengali nouns do not change with the count, so the two branches are usually identical: `{count, plural, one {#টি পোস্ট} other {#টি পোস্ট}}`. Still write both.

## Words that stay in English (Latin script)

Quackback, Quackback AI, Copilot, Messenger, AI, and every brand or provider name (GitHub, Slack, Jira, Linear, Stripe, Google, Microsoft, ntfy, OpenRouter).
Acronyms: SSO, SLA, CSAT, API, URL, DNS, SPF, DKIM, DMARC, MCP, OIDC, SAML, HTML, CSS, JSON, CSV, PDF.
Code, keys, URLs, HTTP header names, CLI commands, env variables and `<tags>` stay exactly as written.

## Loanwords in Bengali script

Common tech words are transliterated, not translated, exactly as the glossary spells them: পোস্ট, বোর্ড, রোডম্যাপ, ইনবক্স, টিকিট, ওয়ার্কস্পেস, ট্যাগ, স্ট্যাটাস, ওয়ার্কফ্লো, ম্যাক্রো, সেগমেন্ট, উইজেট, ইমেল, লিংক, ফাইল, অ্যাকাউন্ট, পাসওয়ার্ড, ড্যাশবোর্ড. Do not mix spellings (ইমেল, never ই-মেইল or ইমেইল; লিংক, never লিঙ্ক).

## Product words, a reminder

A feedback **board** is "বোর্ড". The **changelog** section is "আপডেট" and one entry is a "ঘোষণা". The **help center** is "সহায়তা কেন্দ্র" and its pages are "নিবন্ধ". A **teammate** is a "সহকর্মী"; a **contact** is a "পরিচিতি". A status-page **incident** is a "বিভ্রাট". Write each term exactly as the glossary does, every time.

## Length

Short UI labels stay short: a two-word English button is a two- or three-word Bengali button. Drop "একটি" in labels ("নতুন পোস্ট", not "একটি নতুন পোস্ট"). If Bengali runs long, rephrase rather than abbreviate.

## From the glossary

- register: আপনি
