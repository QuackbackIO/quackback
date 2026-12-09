#!/usr/bin/env bun
/**
 * Reports and records which English each translation was made from (the
 * source lock, src/locales/lock/source-hashes.json; see
 * src/locales/tooling/sources.ts). Calls no model.
 *
 * Usage: bun run i18n:sources [--check [--base <rev>]] [--write]
 *                             [--accept <key or prefix>... [--locale <code>]...]
 *   (no flag)   list the keys whose English changed since they were
 *               translated, with the old and new English, and the keys the
 *               lock has no hash for
 *   --check     the same as a check: with --base, exit 1 when a key whose
 *               English changed (or that was added) since <rev> is stale or
 *               has no hash; stale keys from before <rev> are only warned about
 *   --write     record the keys the lock has no hash for as translated from
 *               today's English (after adding a key and its translations by
 *               hand), and drop the keys en.json no longer has
 *   --accept    record these stale keys (a key, or a prefix ending in a dot)
 *               as translated from today's English, in every language or the
 *               --locale ones: after editing the translations by hand, or
 *               when the English changed without changing what it says
 */
import { SUPPORTED_LOCALES } from '../src/lib/shared/i18n'
import { readCatalogue } from '../src/locales/tooling/catalogue'
import { englishAt, englishFinder } from '../src/locales/tooling/english-history'
import {
  checkSources,
  pruneLock,
  readLock,
  recordedHash,
  recordSources,
  wordDiff,
  writeLock,
  type KeyProblem,
} from '../src/locales/tooling/sources'

function values(flag: string): string[] {
  const out: string[] = []
  process.argv.forEach((arg, i) => {
    if (arg === flag && process.argv[i + 1]) out.push(process.argv[i + 1])
  })
  return out
}
/** Every value after `flag` up to the next flag. */
function list(flag: string): string[] {
  const start = process.argv.indexOf(flag)
  if (start === -1) return []
  const rest = process.argv.slice(start + 1)
  const end = rest.findIndex((arg) => arg.startsWith('--'))
  return end === -1 ? rest : rest.slice(0, end)
}

const LOCALES = SUPPORTED_LOCALES.filter((code) => code !== 'en')
const en = readCatalogue('en')
const lock = readLock()
const inActions = process.env.GITHUB_ACTIONS === 'true'

const languages = (locales: readonly string[]) =>
  locales.length === LOCALES.length ? 'every language' : locales.join(', ')

// Without a base, every stale or unrecorded key is in the warnings.
const { warnStale: stale, warnUnrecorded: unrecorded } = checkSources({
  en,
  lock,
  locales: LOCALES,
})

if (process.argv.includes('--write')) {
  const catalogues = Object.fromEntries(LOCALES.map((locale) => [locale, readCatalogue(locale)]))
  const translated = unrecorded.flatMap(({ key, locales }) =>
    locales.filter((locale) => catalogues[locale][key]?.trim()).map((locale) => ({ key, locale }))
  )
  writeLock(recordSources(pruneLock(lock, en), en, LOCALES, translated))
  process.stdout.write(
    `Recorded ${unrecorded.length} key(s); ${stale.length} stale key(s) left as they are.\n`
  )
  process.exit(0)
}

if (process.argv.includes('--accept')) {
  const targets = list('--accept')
  const only = values('--locale')
  if (targets.length === 0) {
    process.stderr.write('Name the keys (or prefixes ending in a dot) to accept.\n')
    process.exit(1)
  }
  const matches = (key: string) =>
    targets.some((t) => key === t || (t.endsWith('.') && key.startsWith(t)))
  const accepted = stale.flatMap(({ key, locales }) =>
    matches(key)
      ? locales
          .filter((locale) => only.length === 0 || only.includes(locale))
          .map((locale) => ({ key, locale }))
      : []
  )
  writeLock(recordSources(lock, en, LOCALES, accepted))
  process.stdout.write(
    `Accepted ${accepted.length} translation(s) of ${new Set(accepted.map((a) => a.key)).size} key(s).\n`
  )
  process.exit(0)
}

const check = process.argv.includes('--check')
const base = values('--base')[0]
const oldEnglish = englishFinder()

function describe(key: string, locales: readonly string[]): string {
  const now = en[key]
  const was = oldEnglish(key, recordedHash(lock, key, locales[0])!)
  return [
    `${key} (${languages(locales)})`,
    `  English was: ${was ?? '(not found in git history)'}`,
    `  English now: ${now}`,
    ...(was === undefined ? [] : [`  change:      ${wordDiff(was, now)}`]),
  ].join('\n')
}

if (!check) {
  if (stale.length > 0) {
    process.stdout.write(
      `${stale.length} key(s) changed in en.json since they were translated:\n\n`
    )
    for (const { key, locales } of stale) process.stdout.write(`${describe(key, locales)}\n\n`)
    process.stdout.write(
      'Draft them again with `bun run i18n:translate --missing`, or edit the translations by hand and run `bun run i18n:sources --accept <key>`.\n'
    )
  }
  if (unrecorded.length > 0) {
    process.stdout.write(
      `${unrecorded.length} key(s) have no source hash: run \`bun run i18n:sources --write\` once their translations are in.\n`
    )
  }
  if (stale.length === 0 && unrecorded.length === 0)
    process.stdout.write('Every translation is current.\n')
  process.exit(0)
}

/** A line GitHub shows as an annotation, or plain text elsewhere. */
function annotate(level: 'error' | 'warning', message: string): void {
  const text = message.replace(/\n/g, inActions ? '%0A' : '\n')
  process.stdout.write(
    inActions ? `::${level} file=apps/web/src/locales/en.json::${text}\n` : `${level}: ${message}\n`
  )
}

const baseEnglish = base ? englishAt(base) : undefined
if (base && !baseEnglish)
  annotate('warning', `Could not read en.json at ${base}; checked nothing against it.`)
const result = checkSources({ en, lock, locales: LOCALES, base: baseEnglish })

const failures = [
  ...result.stale.map(({ key, locales }) => describe(key, locales)),
  ...result.unrecorded.map(({ key, locales }) => `${key} (${languages(locales)}): no source hash`),
]
for (const failure of failures) annotate('error', failure)
if (failures.length > 0) {
  process.stdout.write(
    `\n${failures.length} key(s) whose English this change adds or rewrites are not translated from it. Run \`bun run i18n:translate --missing\` to draft them, or edit them by hand and run \`bun run i18n:sources --accept <key>\` (a reworded key) or \`bun run i18n:sources --write\` (a new key).\n`
  )
}

/** The first few keys, for a warning. */
const sample = (problems: readonly KeyProblem[]) =>
  problems
    .slice(0, 5)
    .map(({ key }) => key)
    .join(', ') + (problems.length > 5 ? ', ...' : '')
if (result.warnStale.length > 0) {
  annotate(
    'warning',
    `${result.warnStale.length} key(s) changed in en.json since they were translated (${sample(result.warnStale)}). Run \`bun run i18n:sources\` to list them.`
  )
}
if (result.warnUnrecorded.length > 0) {
  annotate(
    'warning',
    `${result.warnUnrecorded.length} key(s) have no source hash (${sample(result.warnUnrecorded)}). Run \`bun run i18n:sources --write\`.`
  )
}
if (failures.length > 0) process.exit(1)
