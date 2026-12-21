# Translating Quackback

Quackback ships in every language listed in the language table,
`apps/web/src/lib/shared/languages.ts`: English (`en`), German (`de`), French
(`fr`), Spanish (`es`), Arabic (`ar`), Russian (`ru`), Brazilian Portuguese
(`pt-br`), Simplified Chinese (`zh-cn`), Traditional Chinese (`zh-tw`), Dutch
(`nl`), Polish (`pl`), Thai (`th`), Ukrainian (`uk`) and the languages added
after them, each with a row at the end of the table.

This guide is for contributors who add or change text in the app. It covers
where strings live, how a page loads them, dates and numbers, and the tests
that keep the catalogues complete.

## Where strings live

Each language has one flat JSON catalogue in `apps/web/src/locales/<locale>.json`:
a map from a message key to its text. The English in `en.json` is the source.

Code names each message by its key and carries its English beside it:

```tsx
;<FormattedMessage id="admin.inbox.list.unassigned" defaultMessage="Unassigned" />

intl.formatMessage({ id: 'admin.inbox.list.empty', defaultMessage: 'No conversations' })
```

The English in code must be the English in `en.json`, word for word. English
pages render straight from the code and send no catalogue at all.

### Keys

- Admin: `admin.<area>.<component>.<name>`, for example `admin.inbox.list.unassigned`.
- Emails: `email.<template>.<name>`.
- The portal, the widget and the help center keep their own prefixes
  (`portal.`, `widget.`, `portal.hc.`).

Name a key after what the text is for, not after its English, so a change of
wording keeps the key.

### Adding a string

1. Write the `<FormattedMessage>` or `formatMessage` call with a new key and
   its English.
2. Add the key to `en.json` with the same English.
3. Add the key to the 12 other catalogues with a real translation. A value
   must not be empty or a copy of the English, unless the word really is the
   same in that language (brand names, `AI`, `PDF`); those are listed in
   `SAME_AS_ENGLISH` in `locales/__tests__/locale-parity.test.ts`.
4. Run `bun run i18n:sources --write` from `apps/web` to record which
   English the translations were made from (see
   [When the English changes](#when-the-english-changes)). `i18n:translate`
   records the keys it drafts by itself.
5. Run the catalogue tests (see [Tests](#tests)).

### Writing the text

- Use ICU messages for counts and values:
  `{count, plural, one {# conversation} other {# conversations}}`. Never build a
  sentence by joining strings in code; word order differs between languages.
- No em dash, en dash or horizontal bar, in any language: a sentence takes a
  full stop, comma or colon, and a range takes words ("from {start} to {end}").
- Keep each language's own words for the product's parts. Read the existing
  catalogue first and reuse its terms. Some conventions:
  - German uses "du" and keeps "Board".
  - French: board is "Catégorie", changelog is "Nouveautés", roadmap is
    "Feuille de route".
  - Spanish uses "tú".
  - Brazilian Portuguese keeps "Feedback", "Roadmap" and "Changelog".
  - Traditional Chinese uses "你".
  - Polish uses the "Ty" form and calls feedback "Zgłoszenia".
  - Dutch uses "je".
  - Italian uses "tu".
  - European Portuguese addresses the reader with third-person verb forms
    and no pronoun, and quotes with « ».
  - Swedish, Danish and Norwegian Bokmål use "du".
  - Finnish uses "sinä".
  - Turkish uses "siz".
  - Indonesian uses "Anda", always with a capital A.
  - Romanian uses the polite plural, "dumneavoastră".
  - Hungarian addresses the reader through the informal verb form with no
    pronoun, and buttons use the action noun ("Mentés").
  - Each language's full conventions are in
    `apps/web/src/locales/glossary/<code>.md`.
- Names that a workspace wrote (boards, statuses, teams, custom roles) are
  shown as written and never go in the catalogue.
- The server returns error codes and values, not English sentences, for a
  page to show. The page turns the code into a catalogue message. Server log
  messages stay in English.

## How a page loads its strings

A page sends only the strings it can show, because page sizes have budgets
(`apps/web/perf/budgets.json`).

Strings that only one area of the app shows belong to a message area, listed
in `AREA_MESSAGE_PREFIXES` in `apps/web/src/lib/shared/i18n.ts`. Pages leave
area strings out of the catalogue they send, and each area loads its own:

- **Admin areas.** Each admin page belongs to one area (for example
  `adminInbox` for `admin.inbox.`). The page's route loader spreads
  `...(await seedAdminAreas(context.personLocale, 'adminInbox'))` into its
  data (or returns it, when it has nothing else to return), and the admin
  layout hands those strings to everything the route renders. The
  admin shell (the rail, menus, search, notifications and shared dialogs) has
  no area: its strings ride the admin layout's own seed.
- **Portal areas.** A portal route loader calls `seedAreaMessages` and wraps
  the page in `<AreaMessages area="..." messages={...}>`.
- **Surfaces that open on a click** (a modal that any page opens, say) mount
  `<AreaMessages area="...">` without `messages`; the strings load as the
  surface opens.

Two tests keep this honest:

- `components/shared/__tests__/area-message-boundary.test.ts` checks that an
  area's strings are used only by its own modules, and that those modules are
  reached only through the routes that load the area (or through a surface
  that mounts the area itself).
- `routes/admin/__tests__/admin-route-areas.test.ts` lists every admin page
  with its area. A new admin page fails it until you add the page to the list
  and seed its area in the loader.

### The page language

Admin follows each person's own language (Preferences > Appearance), and the
browser's language when they chose "Automatic". While admin is being
translated area by area, the document stays `lang="en" dir="ltr"` except on
routes listed in `LOCALIZED_ROUTE_IDS` (`lib/shared/document-locale.ts`). An
area's translation adds its routes there once the area is fully translated.

## Dates and numbers

Format dates and numbers in the page's language, never in a fixed one or the
runtime's default (which differs between the server and the browser and
breaks hydration):

- `<LocalDate date={...} options={...} />` for a date in the page, or
  `useLocalDateFormatter()` for a date that goes into a prop or a string.
- `useFormatNumber()` for numbers and money.
- `<TimeAgo date={...} />` for relative times ("3 days ago").

Every language shows the Gregorian calendar and Latin digits (0-9). Some
languages default to another calendar or to their own digits in the Unicode
data (Thai counts Buddhist years, Persian uses the Persian calendar, Bengali
writes Bengali digits), and runtimes disagree on some of them, which would
also break hydration. `lib/shared/intl-calendar.ts` pins both for the
languages in `PINNED_LANGUAGES`, for every formatter the server and the
browser create; a locale that names its own calendar (`th-u-ca-buddhist`)
keeps it.

`locales/__tests__/admin-formats.test.tsx` fails on a format pinned to
`'en-US'` or left to the runtime default in admin code.

## Right to left

Arabic reads right to left, so the page mirrors: what sits on the left in
English sits on the right. Flex and grid layouts mirror by themselves; a class
that names a side does not. Use the logical class, which follows the reading
direction:

| Instead of                      | Use                             |
| ------------------------------- | ------------------------------- |
| `ml-2`, `mr-2`                  | `ms-2`, `me-2`                  |
| `pl-3`, `pr-3`                  | `ps-3`, `pe-3`                  |
| `left-0`, `right-0`             | `start-0`, `end-0`              |
| `text-left`, `text-right`       | `text-start`, `text-end`        |
| `border-l`, `border-r`          | `border-s`, `border-e`          |
| `rounded-l-md`, `rounded-tr-md` | `rounded-s-md`, `rounded-se-md` |

Icons that point back or next (`ChevronLeftIcon`, `ChevronRightIcon`,
`ArrowLeftIcon`, `ArrowRightIcon`) turn round with `rtl:-scale-x-100`. A
chevron that turns down when open with `rotate-90` also needs
`rtl:-rotate-90`, because the mirror flips the turn. A down chevron turned
sideways with `-rotate-90` (pointing next while closed) needs `rtl:rotate-90`
to point the other way. An icon passed by reference (`icon={ArrowLeft}`) goes
through a small component that renders it with the mirror.

A sideways move (`translate-x-4`, such as a switch's thumb) needs the opposite
move beside it, `rtl:-translate-x-4`, in the same class string.

An arrow typed as text (`&larr;`, `→`, `{'→'}`) cannot turn round. Use a
direction icon with `rtl:-scale-x-100`. An arrow inside a catalogue message is part of the
words, so each language writes it the way it reads (Arabic writes `←`).

Arrow keys follow what the reader sees: in a row of choices, the Left key
moves to the choice on the left, which is the next one in right to left. Use
`arrowStep` from `lib/client/arrow-step.ts`. A colour area or other control
drawn left to right in both directions keeps the physical keys.

Keep a physical side only where the side really is physical: a box centred
with `left-1/2 -translate-x-1/2`, a sheet that slides in from the side its
`side` prop names, a column of numbers aligned to the right, padding that
keeps clear of a device's left or right safe area.

These rules cover the portal, help center, widget and sign-in pages as well
as admin: they show Arabic to visitors already.

To see a page right to left before its area is translated, set `dir="rtl"`
on the page's `<html>` element in the browser's developer tools.

## Add a language

Everything the app knows about a language, apart from its catalogue, is one
row in the language table, `apps/web/src/lib/shared/languages.ts`: its code,
its name in itself, its English name, the CLDR tag its names come from, its
script and its direction. The pickers, the help center language switcher,
the Copilot translate menu, the Messenger translation picker, the API and
MCP descriptions and the model prompts all read the table.

1. Add the code to `SUPPORTED_LOCALES` in `apps/web/src/lib/shared/i18n.ts`,
   and the row to the end of `LANGUAGES` in `languages.ts`. A right-to-left
   language also goes in `RTL_LOCALES` there. A language known by an older
   or second code (`iw` for Hebrew, `no` for Norwegian, `tl` for Filipino)
   adds it to `LOCALE_ALIASES`. A language whose Unicode default is another
   calendar or other digits goes in `PINNED_LANGUAGES`
   (`lib/shared/intl-calendar.ts`); `intl-calendar.test.tsx` fails until it
   does.

   The row also says how help center search reads the language:
   `regconfig` is the Postgres text-search config `regconfigForLocale`
   (`packages/db/src/schema/kb.ts`) gives its code, `simple` (words as
   written) for a language with no stemmer; `search` is `substring` for a
   language that puts no spaces between words (Chinese, Japanese, Thai),
   which is then matched by a word anywhere inside the text, and `words`
   otherwise. `LOCALE_TO_REGCONFIG` already maps the planned languages that
   have a stemmer in every supported Postgres. Mapping another one changes
   the generated search columns, so it needs a migration that adds new
   columns beside the old ones, and a later one that drops the old ones.

2. Write the language's glossary, `apps/web/src/locales/glossary/<code>.json`:
   an array of `{ "en": "board", "<code>": "<its word>", "note": "..." }`
   for the product's words (post, board, roadmap, changelog, help center,
   conversation, ticket and the others the existing glossaries list), and
   its conventions beside it in `<code>.md` (form of address, punctuation,
   words kept in English).
3. Draft the catalogue, `apps/web/src/locales/<code>.json`:

   ```sh
   bun run i18n:translate --locale <code>
   ```

   See [the translation pipeline](#the-translation-pipeline). Review the
   drafts it lists, then read the catalogue through as a native reader. A
   new language has no `SAME_AS_ENGLISH` list yet, so a word it keeps in
   English (a product name, "Webhook") comes back for review as "identical
   to the English": add the right ones to its list (step 5) and run the
   pipeline again.

4. Generate the language's name in every catalogue, and every language's
   name in the new one:

   ```sh
   bun run i18n:language-names
   ```

   The names come from the Unicode CLDR data and are written once: a name a
   catalogue already has is never replaced, so fix a wrong one in the
   catalogue by hand. Then record the new names in the source lock with
   `bun run i18n:sources --write`. The script lists names that read the same as English
   (German writes "Thai" too); check each and add the right ones to
   `SAME_AS_ENGLISH`.

5. Add the words the language keeps in English to `SAME_AS_ENGLISH` in
   `locales/__tests__/same-as-english.ts`. A long list goes in its own file,
   `locales/__tests__/same-as-english/<code>.ts`, imported there.
6. Add the language to the widget SDK, which cannot import the app:
   `WIDGET_LOCALES` in `packages/widget/src/types.ts`, its labels in
   `packages/widget/src/core/labels.ts`, and the list in
   `packages/widget/README.md`. The toast region's word for
   "Notifications" in `apps/web/src/components/ui/sonner.tsx` follows the
   same rule.
7. Add the language to the end-to-end lists, which name languages on
   purpose rather than read the table: `NON_LATIN_LOCALES` in
   `apps/web/e2e/support/languages-admin.ts` for a language not written in
   Latin letters, `BROWSER_LANGUAGES` in
   `e2e/tests/support/widget-host-features.spec.ts` (a browser tag and the
   widget language it gets), and `PICKER_ORDER` in
   `e2e/tests/support/languages-table.spec.ts`.
8. Run the [tests](#tests). TypeScript names any list still missing the new
   code. A test that uses the new language as its example of one the product
   lacks needs another example (Esperanto, `eo`, is one no plan adds).
9. Pass the quality gate before the language ships, and record the result in
   the pull request: an independent read as a native reader of every key
   visitors see and at least a fifth of each admin area's keys (all of them
   for a language with little text online), a back-translation of a sample
   of 200 keys, and a check that the glossary words and one register are
   used throughout. Then read the pages in the new language for layout:
   sideways scroll, wrapping and clipped tall letters.
10. Name the language in the release notes.

There is no command that adds a language: each step above is one command
or a line in a file, and a wrapper would hide which files changed.

## The translation pipeline

`bun run i18n:translate` drafts catalogue keys with a model, from
`apps/web`:

```sh
bun run i18n:translate --missing           # every language: the keys en.json has and it lacks
bun run i18n:translate --locale de         # one language
bun run i18n:translate --missing --keys admin.inbox.   # only keys under a prefix
bun run i18n:translate --missing --dry-run # what would be drafted, and the first prompt
```

It sends about 80 keys per call, whole screens together, each with its
English, the translation of a related language for meaning (Russian for
Ukrainian, Brazilian Portuguese for European Portuguese) and the
language's glossary and conventions. Every draft must pass the checks the
catalogue tests run (`locales/tooling/checks.ts`): it parses as an ICU
message, keeps the English's placeholders and tags, has every plural
branch the language needs, uses no long dash, is in the language's
script and is not the English copied over. A draft that fails goes back
once with its problems; one that fails again is listed for review
(`--review <file>`) and not written.

Drafts that pass are written. Longer than 1.6 times the English, a missed
glossary word, or the same English translated two ways is printed as a
warning beside the draft, not refused: a language that changes a word's
ending (German, Polish, Russian, Arabic) uses the glossary word in a form
the check does not find, and two translations of one English can both be
right in different places. Read the warnings when you review the drafts.

The model is any OpenAI-compatible chat API: set `OPENAI_API_KEY`,
`OPENAI_BASE_URL` and `I18N_TRANSLATE_MODEL` (or `AI_CHAT_MODEL`).

After adding strings to `en.json`, `--missing` drafts them for every
language. Read the drafts before you commit them.

### When the English changes

Each translation records the English it was made from: the source lock,
`apps/web/src/locales/lock/source-hashes.json`, holds a short hash of that
English for every key. It is one file for every language, and a key is one
line holding one hash while all languages were translated from the same
English, so a reworded string changes one line of it. A language that lags
behind the others gets its own hash beside a `"*"` for the rest.

When you change the English of an existing key, its translations are
stale: they still say what the old English said. Then:

```sh
bun run i18n:sources                                  # list stale keys, old and new English side by side
bun run i18n:translate --locale <code> --keys <key>   # draft one key again in one language
bun run i18n:sources --accept <key>                   # record hand-edited translations as current
bun run i18n:sources --write                          # record new keys translated by hand
```

`i18n:translate` treats a stale key like a missing one, with one
exception. When the English changed only a little (the same placeholders,
plurals and tags, and at most 40% of the words), it does not draft the
string again, which could change words that were fine. It prints the old
and new English, the change word by word, each language's translation and
the command that accepts the languages it showed, and lists them in the
review file:

```
admin.posts.delete.confirm
  English was: Delete this post and its votes
  English now: Delete this post and its comments
  change:      Delete this post and its [-votes-] {+comments+}
  de: Diesen Beitrag und seine Stimmen löschen
  nl: Dit bericht en de stemmen erop verwijderen

Then accept the languages you edited:
bun run i18n:sources --accept admin.posts.delete.confirm --locale de --locale nl
```

Edit each translation, then run `bun run i18n:sources --accept <key>` (add
`--locale <code>` to accept some languages only). Use `--accept` too when the
English changed without changing what it says, such as a fixed typo.
`--accept` prints every key and language it records with the old and new
English, and records nothing and exits 1 when a key, prefix or language
matches nothing, so a typo cannot pass silently. A drafted key is recorded
in the lock as it is written.

A key you add with its translations by hand has no hash yet: run
`bun run i18n:sources --write` to record it. `--write` compares `en.json`
with where your branch forked from `origin/main` (or `--base <rev>`). It
records only keys that are new, or whose English is the same as there; it
lists each key it records. A key with no hash whose English you reworded is
refused, because its translations may still say the old English: fix them
and run `--accept`. `--force` records it anyway, for when the translations
were already made from the new English. `--write` never touches a stale
key, and drops the keys `en.json` no longer has.

CI runs `bun run i18n:sources --check --base <the main the pull request is tested against>`.
It fails when a key the pull request adds or rewords in `en.json` is stale
or has no hash in any language, so the lock is always updated in the same
pull request as the English. A new key is pointed at `--write`; a reworded
one at editing its translations and `--accept`, with the old English taken
from the base. Keys that were stale or had no hash before the pull request,
and lock entries for keys `en.json` no longer has, are reported as warnings
and never fail it.

To draft many stale keys at once, `bun run i18n:translate --missing` drafts
every stale and missing key in every language with the model: check the
cost first with `--dry-run`.

## Tests

Run these from `apps/web`:

```sh
TMPDIR=~/.cache/vt-tmp npx vitest run src/locales src/components/shared/__tests__/area-message-boundary.test.ts src/routes/admin/__tests__/admin-route-areas.test.ts
```

- `locale-parity.test.ts`: every catalogue has the same keys, with no empty
  values and no copied English.
- `locale-icu-syntax.test.ts`: every message parses and keeps the English's
  rich text tags.
- `locale-plurals.test.ts`: every plural has the branches its language needs
  for a whole-number count (Polish one, few and many). Arabic messages that
  lacked a branch when the test was written are listed in
  `locale-plurals-baseline.json`, which may only shrink.
- `locale-script.test.ts`: each catalogue is in its language's script, with
  no letters from another one.
- `components/ui/__tests__/intl-calendar.test.tsx`: every language formats
  dates in Gregorian years and numbers in 0-9.
- `search-regconfig.db.test.ts` (help center): every search config a
  language maps to exists in Postgres.
- `default-messages.test.ts`: the English in code equals `en.json`.
- `tooling/__tests__/sources.test.ts`: the source lock's hashes, stale keys
  and what `i18n:translate` drafts again.
- `locale-vocabulary.test.ts`: no long dashes, one word per product.
- `admin-english-ratchet.test.ts`: admin code does not gain English.
- `admin-direction-ratchet.test.ts`: admin, portal and widget code does not
  gain left/right classes, direction icons that do not turn round, sideways
  moves that go one way, or arrows typed as text.

### The English ratchet

`admin-english-ratchet.test.ts` reads the admin source files with a TypeScript
parser and counts the English in code in each one: text between tags; the
`label`, `placeholder`, `searchPlaceholder`, `title`, `srTitle`,
`description`, `aria-label` and similar props, and any prop named like one
(a name ending in `Label`, `Message`, `Title`, `Placeholder` and the like,
such as `submitLabel`); a `section` that starts with a capital
(`section="Incidents"`, not a key such as `section="overview"`); the same
fields on plain objects; a variable named like one that holds capitalised
text (`const description = ok ? 'Needs…' : '…'`); a template shown between
tags (``{`${n} services`}``); toast messages and the fallback words of
`errorText`, `unplannedErrorText` and `toastError`; the default of a
parameter or prop that holds copy (`cancelLabel = 'Cancel'`); and text a function
returns that starts with a capital and then a lowercase letter
(`return 'Empty message'`, `() => 'Untitled'`). Text between tags
and in those props counts even when it is one lowercase word (`{n} members`),
and a message built with values (``toast.error(`Could not save ${name}`)``)
counts too. It compares each count with `admin-english-baseline.json` beside
the test.

- A count may go down. It may never go up.
- A file the baseline does not list must have none, so a new file is written
  with the catalogue from the start.

A failure names the file, the count, the baseline and each string:

```
components/admin/inbox/inbox-filters.tsx has 3 English strings in code (baseline 0):
  line 41 "Assigned to me"
  line 58 placeholder="Search conversations..."
  line 77 toast.error("Could not save the view")
Move these strings to the catalog (en.json and the 12 other languages).
```

The direction ratchet works the same way with `admin-direction-baseline.json`
and names the logical class to use:

```
components/admin/settings/team/member-row.tsx has 2 left/right classes, unmirrored icons or one-way moves (baseline 0):
  line 23 ml-3 use ms-3
  line 40 text-left use text-start
```

The baseline keeps the few sides that are physical on purpose.

When you move strings to the catalogue (or switch a class to its logical
form), the counts drop and the test asks you to lower the baseline:

```sh
bun run i18n:baseline
```

The script only lowers counts and drops files that have none or are gone; it
never raises a count or adds a file. When you rename or move a file that still
has English in it, carry its allowance to the new path in the same run:

```sh
bun run i18n:baseline --move components/admin/old-name.tsx components/admin/new-name.tsx
```

Commit the baseline with your change.
