# Hindi (hi) conventions for Quackback

Read with `glossary.json` (fixed terms, with gender) and `../src/translating.md`. Write the
everyday Hindi that Google, Paytm or Flipkart use in their apps: Devanagari script, common
English loanwords written in Devanagari where Indians actually say them (`सेटिंग`, `पोस्ट`,
`साइन इन`), and plain Hindi words where they are just as natural (`बातचीत`, `जवाब`,
`खोजें`). Avoid stiff Sanskritised officialese (`संगणक`, `अभिलेखागार`, `पासवर्ड` not `कूटशब्द`).

## Register and form of address

- Address the reader as **आप**, always. Never `तुम` or `तू`.
- Buttons and instructions use the polite imperative in **-एं / -ें**: `सेव करें`, `मिटाएं`,
  `जोड़ें`, `खोजें`, `फिर से कोशिश करें`. Never the bare form (`सेव करो`) or `-इए` (`कीजिए`).
- Write the endings with anusvara, not chandrabindu, everywhere: `जाएं`, `सूचनाएं`,
  `टिप्पणियां` (not `जाएँ`, `सूचनाएँ`). Use the nukta consistently: `फ़ीडबैक`, `ज़रूरी`,
  `फ़िल्टर`, `ज़्यादा`.
- Polite, friendly, not stiff. Drop `आपका/आपकी` when the label is clear without it
  (`प्रोफ़ाइल`, not `आपकी प्रोफ़ाइल`; `बदलाव सेव करें`, not `अपने बदलाव सेव करें`).
- The workspace team or product speaks as **हम** (`हम यहां जवाब देंगे`).
- Do not open messages with `कृपया` unless the English says "please", and use it at most once.
- Errors: short and plain. "Failed to save the view" = `व्यू सेव नहीं हो सका`; "Could not load
  X" = `X लोड नहीं हो सका`; "Something went wrong" = `कुछ गड़बड़ हो गई`; "Please try again" =
  `फिर से कोशिश करें`.
- Empty states: `अभी कोई बातचीत नहीं है`, `कोई नतीजा नहीं मिला`.
- One register for admin, portal, widget and emails.

## Gender and agreement

- Adjectives, participles and verbs agree with the noun's gender (see `gender` in the
  glossary): `नई पोस्ट` (f), `नया टिकट` (m), `बातचीत बंद हो गई` (f), `लेख प्रकाशित हो गया` (m).
- A placeholder holding a person's name has unknown gender. Prefer constructions that do
  not agree with the person: the ergative `ने` form, where the verb agrees with the object
  (`{name} ने टिप्पणी की`, `{name} ने पोस्ट को मर्ज किया`), or a noun phrase
  (`{name} द्वारा`). When that is impossible, use the masculine honorific plural
  (`{name} शामिल हुए`).
- A placeholder holding a thing (`{board}`, `{title}`) is followed by `का/की/के` agreeing
  with the next noun, not with the placeholder: `{board} की पोस्ट`, `{board} का नाम`.

## Capitalisation

- Devanagari has no case. Latin names keep their own case: Quackback, Quackback AI,
  Copilot, Messenger, Slack, GitHub, AI, API, SSO.
- Labels, buttons, headings, tabs and menu items are short noun phrases or polite
  imperatives (`बदलाव सेव करें`, `टीम सदस्य को आमंत्रित करें`). Do not add a full stop to a label.

## Punctuation

- Full sentences end with the purna viram **।** (`आपका जवाब भेज दिया गया है।`). `?` and `!`
  stay as they are. A label without a stop in English stays without one.
- No em dash or en dash. Use a comma, a colon, or a new sentence. A range is `1-5` or
  `1 से 5`.
- Quotes: the same straight or curly double quotes the English uses (`"…"`).
- Colon, question mark, exclamation mark: no space before, one space after
  (`डोमेन: {domain}`).
- Keep `·` separators, `…` (single character), `/` and `&` as in the English. In running
  text "and" is `और`.
- Placeholders move wherever Hindi word order needs them. Hindi is verb-final (SOV) and uses
  postpositions: "Sent to {email}" = `{email} पर भेजा गया`.

## Dates, times and numbers

- Dates and numbers inside `{placeholders}` are formatted by the app (Intl `hi`); write only
  the words around them.
- Use Western digits (0-9), never Devanagari digits (०-९).
- Written by hand: `3 दिसंबर 2026` (day month year). Months: जनवरी, फ़रवरी, मार्च, अप्रैल, मई,
  जून, जुलाई, अगस्त, सितंबर, अक्टूबर, नवंबर, दिसंबर. Weekdays: सोमवार ... रविवार.
- Time: "at {time}" = `{time} बजे`. "{time} UTC" stays `{time} UTC`.
- Numbers written by hand use Indian grouping like Intl `hi`: `1,000`, `1,00,000`; decimal
  point `2.5`. "Use 1,000 characters or fewer" = `ज़्यादा से ज़्यादा 1,000 वर्ण लिखें`.
- Percent with no space: `{pct}%`.
- Relative time: `अभी`, `{n} मिनट पहले`, `आज`, `कल`, `{n} दिन में`.
- Durations: `सेकंड`, `मिनट`, `घंटा/घंटे`, `दिन`, `हफ़्ता/हफ़्ते`, `महीना/महीने`, `साल`.

## Words that stay in English (Latin script)

Quackback, Quackback AI, Copilot, Messenger; all product, brand and protocol names (Slack,
GitHub, Jira, Linear, Google, Microsoft, Stripe, Zapier); acronyms (AI, API, SSO, SAML, OIDC,
SLA, CSAT, CSV, PDF, URL, DNS, HTML, JSON, MCP, OAuth, ID); `webhook`; Markdown; code, URLs,
keys, header names and HTTP methods. Every other loanword is written in Devanagari as fixed in
`glossary.json` (`ईमेल`, `विजेट`, `पोर्टल`, `रोडमैप`, `टैग`).

## Plurals

- `Intl.PluralRules('hi')` has **one** and **other**. Note that **one** covers both 0 and 1
  in Hindi. Write both for every `plural`:
  `{count, plural, one {# टिप्पणी} other {# टिप्पणियां}}`.
- Many nouns do not change (`पोस्ट`, `वोट`, `बातचीत`, `लेख`, `टिकट`); still write both
  branches, they may be identical. Verbs and adjectives may still differ:
  `{count, plural, one {# टिकट खुला है} other {# टिकट खुले हैं}}`.
- Keep exact branches the English has (`=0`, `=1`) and translate their content. An `=0`
  branch is the place for `कोई ... नहीं`.
- Keep every `plural`, `select` and `selectordinal` block, its variable name and every
  `select` key exactly. `#` stays.
- The source has no `selectordinal`. Write ordinals in text as `{n}वां` (`पहला`, `दूसरा`).

## Mechanics

- Never translate placeholder names, `<tag>` names, keys, URLs or code. Keep every tag pair;
  tags may move with word order.
- Keep short labels short; Hindi runs longer than English. Prefer `सेव करें` over a longer
  sentence on a button; on a tight icon button a single word (`बदलें`, `जोड़ें`) is fine.
- Validate each chunk: `bun ../validate.mjs hi <draft.json> <source-chunk.json>`.

## From the glossary

- register: आप
- note: Fixed term choices. Gender (m/f) matters for adjective and verb agreement. Imperative ends in -एं (anusvara, not chandrabindu). See conventions.md.
