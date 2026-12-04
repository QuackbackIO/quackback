# Malay (ms) conventions for Quackback

Read with `glossary.json` (fixed terms) and `../src/translating.md`. Write standard Malaysian
Malay (Bahasa Melayu, DBP spelling) the way Google, Microsoft and Malaysian apps write UI:
natural, short, not a word-by-word rendering.

## This is Malay, not Indonesian

The `id/` drafts sit next to you. Do not borrow from them. Common false friends:

| Indonesian (wrong here) | Malay                                |
| ----------------------- | ------------------------------------ |
| email, surel            | e-mel                                |
| kata sandi              | kata laluan                          |
| pengaturan              | tetapan                              |
| hapus                   | padam (delete), alih keluar (remove) |
| akun                    | akaun                                |
| percakapan              | perbualan                            |
| tautan                  | pautan                               |
| unduh / unggah          | muat turun / muat naik               |
| berkas                  | fail                                 |
| bisa                    | boleh                                |
| perusahaan              | syarikat                             |
| kantor                  | pejabat                              |
| tim, rekan tim          | pasukan, rakan sepasukan             |
| kotak masuk             | peti masuk                           |
| Anda (capital)          | anda (lowercase)                     |

`baharu` = new (adjective: `Perbualan baharu`); `baru` = just now (`baru sahaja`).

## Register and form of address

- Address the reader as **anda**, lowercase mid-sentence (`akaun anda`, `untuk anda`),
  `Anda` only at the start of a sentence. Never `awak`, `kamu`, `engkau`, `-mu`.
- Polite, friendly, not stiff. Drop `anda` when the label is clear without it
  (`Profil`, not `Profil anda`; `Simpan perubahan`).
- The workspace team or product speaks as **kami** (`Kami akan membalas di sini`). Never `kita`.
- Use `Sila` only where English says "please", at most once per message. Do not start every
  message with it.
- Errors: plain and short. "Failed to save the view" = `Gagal menyimpan paparan`;
  "Could not load X" = `Tidak dapat memuatkan X`; "Something went wrong" =
  `Berlaku masalah`; "Please try again" = `Sila cuba lagi`.
- Empty states: `Belum ada perbualan`, `Tiada hasil`.
- One register everywhere: admin, portal, widget, help center and emails.

## Capitalisation

- Sentence case for every label, button, heading, tab and menu item: only the first word
  and proper names take a capital (`Simpan perubahan`, `Tetapan ruang kerja`).
- Glossary terms are lowercase mid-sentence (`pusat bantuan`, `peti masuk`, `peta jalan`),
  except names: Quackback, Quackback AI, Copilot, Messenger, and third-party products
  (Slack, GitHub, Jira, Linear, Google, Microsoft).
- Buttons use the imperative: `Simpan`, `Padam`, `Tambah`, `Hidupkan`, `Terbitkan`, `Gabungkan`.
- State labels use the passive `di-` form: `Ditutup`, `Diarkibkan`, `Ditunda`, `Diterbitkan`.
- Progress text: `Menyimpan…`, `Memuatkan…`, `Menghantar…` (keep the single `…` character).

## Punctuation

- No em dash or en dash. Use a comma, a colon or a new sentence. A range is `1-5` or
  `1 hingga 5`.
- Quotes: use the same marks the English uses (`"…"` or `“…”`).
- Colon and question mark: no space before, one space after (`Domain: {domain}`).
- Keep the English pattern of final punctuation: a label without a full stop stays without one;
  a full sentence ends with a full stop.
- Keep `·`, `…`, `/` and `&` as in the English.

## Grammar notes

- Noun before modifier: "new conversation" = `perbualan baharu`, "help center article" =
  `artikel pusat bantuan`, "AI agent" = `ejen AI`.
- No plural marking after a number or quantity: `3 perbualan`, `beberapa siaran`. Do not
  reduplicate (`perbualan-perbualan`) in UI text.
- Possessive `'s` becomes word order: "{name}'s vote" = `undian {name}`.
- Prepositions: `kepada` for people (`Tugaskan kepada {name}`), `ke` for places
  (`Pindah ke {board}`), `di` for location (`di pusat bantuan`).
- Split long English sentences when it reads better. Placeholders may move anywhere the word
  order needs.

## Dates, times and numbers

The app formats `{placeholders}` with Intl `ms`, which gives `1,234,567.5`, `3 Disember 2026`,
`Khamis, 3 Dis`, `2:30 PTG`, `42%`, `3 hari lalu`. Write only the words around them, and make
hand-written text match:

- Dates: `3 Disember 2026` (day month year, month capitalised, no leading zero). Months:
  Januari, Februari, Mac, April, Mei, Jun, Julai, Ogos, September, Oktober, November, Disember.
  Weekdays: Isnin, Selasa, Rabu, Khamis, Jumaat, Sabtu, Ahad.
- "on {date}" = `pada {date}`; "at {time}" = `pada {time}`; "{time} UTC" stays `{time} UTC`.
- Time is 12-hour with `PG` / `PTG` when written by hand (`9:00 PG`).
- Numbers: comma for thousands, dot for decimals, as in English (`1,000`, `2.5`).
  "Use 1,000 characters or fewer" = `Gunakan 1,000 aksara atau kurang`.
- Percent with no space: `{pct}%`.
- Relative time: `baru sahaja`, `{n} minit lalu`, `semalam`, `hari ini`, `esok`.
- Durations: `saat`, `minit`, `jam`, `hari`, `minggu`, `bulan`, `tahun` (never pluralised).

## Words that stay in English

Quackback, Quackback AI, Copilot, Messenger, and all product, brand and protocol names;
acronyms (AI, API, SSO, SAML, OIDC, SLA, CSAT, CSV, PDF, URL, DNS, HTML, JSON, MCP, OAuth);
the loanwords Malay software already uses as-is: `portal`, `widget`, `webhook`, `token`, `tag`,
`label`, `status`, `domain`, `idea`, `Edit`, `Import`, `Markdown`; code, URLs, keys, header
names and HTTP methods. Everything else is Malay (see `glossary.json`). Do not leave a whole
English sentence or label untranslated: the catalogue tests reject values copied from English
unless the word really is the same in Malay.

## Plurals

- `Intl.PluralRules('ms')` has one cardinal category: **other**. Write only `other` and drop
  the English `one` branch:
  `{count, plural, one {# comment} other {# comments}}` = `{count, plural, other {# komen}}`.
- Keep exact branches the English has (`=0`, `=1`) with their text translated.
- Keep every `plural` and `select` block, its variable name and every `select` key exactly.
  Translate only the text inside branches. `#` stays.
- en.json has no `selectordinal`. For an ordinal written in text use `ke-{n}` (`ke-2`).

## Mechanics

- Never translate placeholder names, `<tag>` names, keys, URLs or code. Keep every tag pair.
- Keep short labels short; Malay runs 20-30% longer than English, so prefer the shorter
  natural word.
- Validate each chunk: `bun ../validate.mjs ms <draft.json> <source-chunk.json>`.

## From the glossary

- register: anda (lowercase mid-sentence)
- note: Fixed term choices. Lowercase entries are lowercased mid-sentence and capitalised at the start of a label. Standard Malaysian Malay, not Indonesian. See conventions.md.
