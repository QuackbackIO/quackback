# Indonesian (id) conventions for Quackback

Read with `id.json` (fixed terms) and `docs/translating.md`. Write natural Indonesian
for software, the way Indonesian apps write their interface, not a word-by-word rendering.

## Register and form of address

- Address the reader as **Anda**, always with a capital A, including the suffix form
  (`akun Anda`, `untuk Anda`). Never `kamu`, `kau`, `Saudara`, `-mu`.
- Polite, friendly, not stiff. Drop `Anda` when the sentence is clear without it
  (`Profil`, not `Profil Anda`; `Simpan perubahan`, not `Simpan perubahan Anda`).
- The workspace team or product speaks as **kami** (`Kami akan membalas di sini`). Never `kita`.
- Do not open every message with `Silakan` or `Mohon`. Use them only where English says
  "please" in an apology or request, and at most once per message.
- Errors: plain and short. "Failed to save the view" = `Gagal menyimpan tampilan`;
  "Could not load X" = `Tidak dapat memuat X`; "Something went wrong" = `Terjadi kesalahan`;
  "Please try again" = `Coba lagi`.
- Empty states: `Belum ada percakapan`, `Tidak ada hasil`.
- Same text for admin, portal, widget and emails: one register everywhere.

## Capitalisation

- Sentence case for every label, button, heading, tab and menu item: only the first word
  and proper names take a capital (`Simpan perubahan`, `Pengaturan ruang kerja`).
- Glossary terms are lowercase mid-sentence (`pusat bantuan`, `kotak masuk`, `roadmap`),
  except names that stay capitalised: Quackback, Quackback AI, Copilot, Messenger, and
  third-party products (Slack, GitHub, Jira, Linear, Google, Microsoft).
- Buttons use the imperative base verb, usually with `-kan`/`-i` where Indonesian needs it:
  `Simpan`, `Hapus`, `Tambahkan`, `Aktifkan`, `Publikasikan`, `Komentari`.
- State labels use the passive `di-` form: `Ditutup`, `Diarsipkan`, `Ditunda`,
  `Dipublikasikan`. Progress uses `Sedang ...`: `Sedang dikerjakan`.
- Progress text: `Menyimpan…`, `Memuat…`, `Mengirim…` (keep the single `…` character).

## Punctuation

- No em dash or en dash. Use a comma, a colon, or a new sentence. A range is `1-5` or
  `1 sampai 5`.
- Quotes: use the same marks the English uses (`"…"` or `“…”`). Do not switch to `«»`.
- Colon and question mark: no space before, one space after (`Domain: {domain}`).
- Keep the English sentence-final punctuation pattern: a label without a full stop stays
  without one; a full sentence ends with a full stop.
- Keep `·` separators, `…`, `/` and `&` as in the English.

## Grammar notes

- Noun before modifier: "new conversation" = `percakapan baru`, "help center article" =
  `artikel pusat bantuan`, "AI agent" = `agen AI`.
- No plural marking after a number or quantity: `3 percakapan`, `beberapa postingan`. Never
  reduplicate (`percakapan-percakapan`) and do not add `buah`/`orang` classifiers unless natural.
- Possessive `'s` becomes word order: "{name}'s vote" = `suara {name}`.
- Keep sentences short; split long English sentences into two when it reads better.
- Placeholders may move anywhere the Indonesian word order needs them.

## Dates, times and numbers

- Dates and numbers inside `{placeholders}` are formatted by the app (Intl `id`): you write
  only the words around them.
- Written by hand in text: `3 Desember 2026` (day month year, month capitalised,
  no leading zero). Weekdays capitalised: `Senin`, `Selasa`.
- Time: 24-hour with a dot, `pukul 14.30`. "at {time}" = `pukul {time}`.
  "{time} UTC" stays `{time} UTC`.
- Numbers in literal text: thousands with a dot, decimals with a comma (`1.000`,
  `2,5`). "Use 1,000 characters or fewer" = `Gunakan maksimal 1.000 karakter`.
- Percent with no space: `{pct}%`.
- Relative time words: `baru saja`, `{n} menit lalu`, `kemarin`, `hari ini`, `besok`.
- Durations: `detik`, `menit`, `jam`, `hari`, `minggu`, `bulan`, `tahun` (never pluralised).

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, and all product, brand and protocol names;
acronyms (AI, API, SSO, SAML, OIDC, SLA, CSAT, CSV, PDF, URL, DNS, HTML, JSON, MCP, OAuth);
the loanwords `email`, `widget`, `portal`, `roadmap`, `webhook`, `token`, `tag`, `filter`,
`monitor`, `subscriber`, `online`, `issue` (tracker), `Markdown`, `Edit`; code, URLs, keys,
header names and HTTP methods. Everything else is Indonesian (see `id.json`).

## Plurals

- `Intl.PluralRules('id')` has one category: **other**. Write only `other` for each
  `plural` and drop the English `one` branch:
  `{count, plural, one {# comment} other {# comments}}` = `{count, plural, other {# komentar}}`.
- Keep any exact branches the English has (`=0`, `=1`) with their content translated.
- Keep every `plural`, `select` and `selectordinal` block, its variable name and every
  `select` key exactly. Translate only the text inside the branches. `#` stays.
- Ordinals: `ke-{n}` style (`ke-2`), one `other` branch.

## Mechanics

- Never translate placeholder names, `<tag>` names, keys, URLs or code. Keep every tag pair.
- Keep short labels short; Indonesian runs about 20-30% longer, so prefer the shorter
  natural word (`Tambah` over `Tambahkan` only on tight `+` buttons).
- Validate each part: `bun ../validate.mjs id <draft.json> <source-part.json>`.
