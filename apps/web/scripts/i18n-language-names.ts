#!/usr/bin/env bun
/**
 * Writes the language name keys (`portal.hc.language.<code>` and
 * `admin.settings.language.name.<code>`) each catalogue lacks, from the
 * Unicode CLDR data, and the English ones from the language table. A name a
 * catalogue already has is kept. Run it after adding a row to the language
 * table (src/lib/shared/languages.ts).
 *
 * Usage: bun run i18n:language-names [--check]
 *   --check  write nothing; exit 1 when a catalogue lacks a name.
 */
import { readCatalogue, withKeys, writeCatalogue } from '../src/locales/tooling/catalogue'
import { languageNameChanges } from '../src/locales/tooling/language-names'
import { SUPPORTED_LOCALES } from '../src/lib/shared/i18n'

const check = process.argv.includes('--check')
const catalogues = Object.fromEntries(SUPPORTED_LOCALES.map((code) => [code, readCatalogue(code)]))
const { changes, sameAsEnglish, missing } = languageNameChanges(catalogues)

for (const [code, additions] of Object.entries(changes)) {
  process.stdout.write(`${code}.json: ${Object.keys(additions).length} name(s)\n`)
  if (!check) writeCatalogue(code, withKeys(catalogues[code], additions))
}
for (const { code, key, value } of sameAsEnglish) {
  process.stdout.write(
    `${code}.json ${key} = "${value}", the same as English: check it, and add it to SAME_AS_ENGLISH.${code} if right\n`
  )
}
for (const { code, key } of missing) {
  process.stderr.write(`${code}.json ${key}: CLDR has no name; write one by hand\n`)
}
if (missing.length > 0 || (check && Object.keys(changes).length > 0)) process.exit(1)
