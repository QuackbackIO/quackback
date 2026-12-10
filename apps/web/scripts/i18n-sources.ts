#!/usr/bin/env bun
/**
 * Reports and records which English each translation was made from (the
 * source lock, src/locales/lock/source-hashes.json; see
 * src/locales/tooling/sources.ts). Calls no model.
 *
 * Usage: bun run i18n:sources [--check] [--write [--force]]
 *                             [--accept <key or prefix>... [--locale <code>]...]
 *                             [--base <rev>]
 *   (no flag)   list the keys whose English changed since they were
 *               translated, with the old and new English, and the keys the
 *               lock has no hash for
 *   --check     the same as a check: with --base, exit 1 when a key whose
 *               English changed (or that was added) since <rev> is stale or
 *               has no hash; stale keys from before <rev> are only warned about
 *   --write     record the keys the lock has no hash for as translated from
 *               today's English (after adding a key and its translations by
 *               hand), and drop the keys en.json no longer has. A key whose
 *               English differs from the base is refused: its translations
 *               may say the old English; --write records the rest, lists it
               and exits 1. --force records it anyway.
 *   --accept    record these keys (a key, or a prefix ending in a dot) as
 *               translated from today's English, in every language or the
 *               --locale ones, when they are stale or have no hash: after
 *               editing the translations by hand, or when the English changed
 *               without changing what it says. Exits 1, recording nothing,
 *               when a key or prefix matches nothing.
 *   --base      the en.json to compare with; for --write and --accept it
 *               defaults to where the branch forked from origin/main
 */
import { SUPPORTED_LOCALES } from '../src/lib/shared/i18n'
import { readCatalogue } from '../src/locales/tooling/catalogue'
import { englishAt, englishFinder, forkPoint } from '../src/locales/tooling/english-history'
import {
  acceptCommand,
  checkAdvice,
  checkSources,
  planAccept,
  planWrite,
  pruneLock,
  readLock,
  recordedHash,
  recordSources,
  sourceHash,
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

const LOCALES: readonly string[] = SUPPORTED_LOCALES.filter((code) => code !== 'en')
const en = readCatalogue('en')
const lock = readLock()
const inActions = process.env.GITHUB_ACTIONS === 'true'
const check = process.argv.includes('--check')
const write = process.argv.includes('--write')
const accept = process.argv.includes('--accept')

const languages = (locales: readonly string[]) =>
  locales.length === LOCALES.length ? 'every language' : locales.join(', ')

/** The base en.json: --base, or for --write and --accept the fork point from origin/main. */
const baseRev = values('--base')[0] ?? (write || accept ? forkPoint() : undefined)
const baseEnglish = baseRev ? englishAt(baseRev) : undefined
const oldEnglish = englishFinder()

/** The English a language's translation of `key` was made from, if it can be found. */
function englishWas(key: string, locale: string): string | undefined {
  const hash = recordedHash(lock, key, locale)
  if (hash === undefined) return undefined
  const atBase = baseEnglish?.[key]
  if (atBase !== undefined && sourceHash(atBase) === hash) return atBase
  return oldEnglish(key, hash)
}

function change(title: string, was: string | undefined, now: string): string {
  return [
    title,
    `  English was: ${was ?? '(not found in git history)'}`,
    `  English now: ${now}`,
    ...(was === undefined ? [] : [`  change:      ${wordDiff(was, now)}`]),
  ].join('\n')
}

/** A stale key's old and new English, with the change word by word. */
function describe(key: string, locales: readonly string[]): string {
  return change(`${key} (${languages(locales)})`, englishWas(key, locales[0]), en[key])
}

/** The first few keys, for a warning. */
function sample(problems: readonly (KeyProblem | string)[]): string {
  return (
    problems
      .slice(0, 5)
      .map((problem) => (typeof problem === 'string' ? problem : problem.key))
      .join(', ') + (problems.length > 5 ? ', ...' : '')
  )
}

const catalogues = () =>
  Object.fromEntries(LOCALES.map((locale) => [locale, readCatalogue(locale)]))

if (write) {
  const force = process.argv.includes('--force')
  if (!baseEnglish && !force) {
    process.stderr.write(
      `Could not read en.json at ${baseRev ?? 'the fork point from origin/main'}, so --write cannot tell new keys from reworded ones. Fetch origin, pass --base <rev>, or pass --force to record every key without a hash.\n`
    )
    process.exit(1)
  }
  const plan = planWrite({
    en,
    lock,
    locales: LOCALES,
    catalogues: catalogues(),
    base: baseEnglish,
    force,
  })
  const pruned = pruneLock(lock, en)
  const dropped = Object.keys(lock).length - Object.keys(pruned).length
  writeLock(recordSources(pruned, en, LOCALES, plan.translated))
  for (const key of plan.recorded) process.stdout.write(`recorded ${key}\n`)
  process.stdout.write(
    `Recorded ${plan.recorded.length} key(s) as translated from today's English; dropped ${dropped} key(s) en.json no longer has.\n`
  )
  if (plan.refused.length > 0) {
    process.stdout.write(
      `\nNot recorded: ${plan.refused.length} key(s) whose English differs from en.json at ${baseRev?.slice(0, 10) ?? 'the base'}, so their translations may still say the old English:\n\n`
    )
    for (const key of plan.refused) {
      process.stdout.write(
        `${change(key, baseEnglish?.[key], en[key])}\n  then:        ${acceptCommand(key, LOCALES, LOCALES)}\n\n`
      )
    }
    process.stdout.write(
      'Edit each translation to say what the new English says, then accept it with the command shown. Use --force only when the translations were already made from the new English.\n'
    )
    process.exit(1)
  }
  process.exit(0)
}

if (accept) {
  const targets = list('--accept')
  const only = values('--locale')
  if (targets.length === 0) {
    process.stderr.write('Name the keys (or prefixes ending in a dot) to accept.\n')
    process.exit(1)
  }
  const unknown = only.filter((locale) => !LOCALES.includes(locale))
  if (unknown.length > 0) {
    process.stderr.write(`Unknown language(s): ${unknown.join(', ')}. Nothing was accepted.\n`)
    process.exit(1)
  }
  const plan = planAccept({ en, lock, locales: LOCALES, catalogues: catalogues(), targets, only })
  if (plan.unmatched.length > 0) {
    process.stderr.write(
      `No stale or unrecorded translation${only.length > 0 ? ` in ${only.join(', ')}` : ''} matches ${plan.unmatched.join(', ')}. Nothing was accepted; run \`bun run i18n:sources\` to list them.\n`
    )
    process.exit(1)
  }
  const byKey = new Map<string, string[]>()
  for (const { key, locale } of plan.accepted) byKey.set(key, [...(byKey.get(key) ?? []), locale])
  for (const [key, locales] of byKey) {
    const was = englishWas(key, locales[0]) ?? baseEnglish?.[key]
    process.stdout.write(`${change(`accepted ${key} (${languages(locales)})`, was, en[key])}\n\n`)
  }
  writeLock(recordSources(lock, en, LOCALES, plan.accepted))
  process.stdout.write(
    `Accepted ${plan.accepted.length} translation(s) of ${byKey.size} key(s) as made from today's English.\n`
  )
  process.exit(0)
}

if (!check) {
  // Without a base, every stale or unrecorded key is in the warnings.
  const {
    warnStale: stale,
    warnUnrecorded: unrecorded,
    orphans,
  } = checkSources({ en, lock, locales: LOCALES })
  if (stale.length > 0) {
    process.stdout.write(
      `${stale.length} key(s) changed in en.json since they were translated:\n\n`
    )
    for (const { key, locales } of stale) process.stdout.write(`${describe(key, locales)}\n\n`)
    process.stdout.write(
      'Edit the translations by hand and run `bun run i18n:sources --accept <key>`, or draft a key again with `bun run i18n:translate --locale <code> --keys <key>`.\n'
    )
  }
  if (unrecorded.length > 0) {
    process.stdout.write(
      `${unrecorded.length} key(s) have no source hash (${sample(unrecorded)}). Once their translations are in, \`bun run i18n:sources --write\` records the new ones; it refuses a reworded key, which needs its translations fixed and then \`--accept\`.\n`
    )
  }
  if (orphans.length > 0) {
    process.stdout.write(
      `${orphans.length} key(s) in the source lock are no longer in en.json (${sample(orphans)}): \`bun run i18n:sources --write\` drops them.\n`
    )
  }
  if (stale.length === 0 && unrecorded.length === 0 && orphans.length === 0)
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

if (baseRev && !baseEnglish)
  annotate('warning', `Could not read en.json at ${baseRev}; checked nothing against it.`)
const result = checkSources({ en, lock, locales: LOCALES, base: baseEnglish })

const failures = [
  ...result.stale.map(({ key, locales }) => describe(key, locales)),
  ...result.reworded.map(({ key, locales }) =>
    change(
      `${key} (${languages(locales)}): reworded, and no source hash`,
      baseEnglish?.[key],
      en[key]
    )
  ),
  ...result.added.map(({ key, locales }) => `${key} (${languages(locales)}): new, no source hash`),
]
for (const failure of failures) annotate('error', failure)
if (failures.length > 0) {
  process.stdout.write(
    `\n${failures.length} key(s) whose English this change adds or rewords are not recorded as translated from it.\n${checkAdvice(result)}\n`
  )
}

if (result.warnStale.length > 0) {
  annotate(
    'warning',
    `${result.warnStale.length} key(s) changed in en.json since they were translated (${sample(result.warnStale)}). Run \`bun run i18n:sources\` to list them.`
  )
}
if (result.warnUnrecorded.length > 0) {
  annotate(
    'warning',
    `${result.warnUnrecorded.length} key(s) have no source hash (${sample(result.warnUnrecorded)}). Run \`bun run i18n:sources\` to list them.`
  )
}
if (result.orphans.length > 0) {
  annotate(
    'warning',
    `${result.orphans.length} key(s) in the source lock are no longer in en.json (${sample(result.orphans)}). Run \`bun run i18n:sources --write\` to drop them.`
  )
}
if (failures.length > 0) process.exit(1)
