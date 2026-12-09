#!/usr/bin/env bun
/**
 * Drafts catalogue keys with a model (see src/locales/tooling/pipeline.ts).
 *
 * A key is drafted when the catalogue lacks it, or when its English changed
 * since the language translated it (the source lock, see
 * src/locales/tooling/sources.ts). A stale key whose English changed only a
 * little is not drafted: it is listed with the old and new English for a
 * person to edit the translation, then accept with `bun run i18n:sources --accept`.
 * Every draft written is recorded in the source lock.
 *
 * Usage: bun run i18n:translate (--missing | --locale <code>...) [--keys <prefix>]...
 *                               [--review <file>] [--dry-run]
 *   --missing       every language: the keys en.json has and its catalogue lacks,
 *                   and the stale ones
 *   --locale <code> one language (repeatable), all keys it lacks or has stale; a language
 *                   with no catalogue yet gets a new one
 *   --keys <prefix> only keys under this prefix (repeatable)
 *   --review <file> where the keys that failed twice, and the small edits, are written
 *                   (default: i18n-review.json in the system temp folder)
 *   --dry-run       call no model; print what would be drafted and the first prompt
 *
 * The model is any OpenAI-compatible chat API: OPENAI_API_KEY, OPENAI_BASE_URL,
 * and I18N_TRANSLATE_MODEL (falls back to AI_CHAT_MODEL).
 */
import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SUPPORTED_LOCALES, type SupportedLocale } from '../src/lib/shared/i18n'
import { LANGUAGES } from '../src/lib/shared/languages'
import { englishFinder } from '../src/locales/tooling/english-history'
import {
  cataloguePath,
  readCatalogue,
  withKeys,
  writeCatalogue,
  type Catalogue,
} from '../src/locales/tooling/catalogue'
import {
  batchKeys,
  buildPrompt,
  loadGuide,
  pendingKeys,
  referenceLanguage,
  translateLanguage,
  type ChatMessage,
  type ReviewItem,
} from '../src/locales/tooling/pipeline'
import {
  acceptCommand,
  formatEdits,
  planStale,
  readLock,
  recordSources,
  writeLock,
  type SmallEdit,
} from '../src/locales/tooling/sources'

function values(flag: string): string[] {
  const out: string[] = []
  process.argv.forEach((arg, i) => {
    if (arg === flag && process.argv[i + 1]) out.push(process.argv[i + 1])
  })
  return out
}

const dryRun = process.argv.includes('--dry-run')
const missing = process.argv.includes('--missing')
const chosen = values('--locale')
const prefixes = values('--keys')
const reviewPath = values('--review')[0] ?? join(tmpdir(), 'i18n-review.json')

const unknown = chosen.filter((code) => !(SUPPORTED_LOCALES as readonly string[]).includes(code))
if (unknown.length > 0) {
  process.stderr.write(
    `Not in SUPPORTED_LOCALES: ${unknown.join(', ')}. Add the language first (docs/translating.md).\n`
  )
  process.exit(1)
}
if (!missing && chosen.length === 0) {
  process.stderr.write('Pass --missing or --locale <code>.\n')
  process.exit(1)
}

const locales = (missing ? SUPPORTED_LOCALES : chosen).filter(
  (code): code is SupportedLocale => code !== 'en'
) as SupportedLocale[]
const en = readCatalogue('en')
const everyLanguage = SUPPORTED_LOCALES.filter((code) => code !== 'en')
let lock = readLock()
const oldEnglish = englishFinder()
const catalogueOf = (code: string): Catalogue =>
  existsSync(cataloguePath(code)) ? readCatalogue(code) : {}

async function chat(messages: ChatMessage[]): Promise<string> {
  const model = process.env.I18N_TRANSLATE_MODEL ?? process.env.AI_CHAT_MODEL
  const key = process.env.OPENAI_API_KEY
  if (!model || !key)
    throw new Error('Set OPENAI_API_KEY and I18N_TRANSLATE_MODEL (or AI_CHAT_MODEL).')
  const base = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.2,
      response_format: { type: 'json_object' },
    }),
  })
  if (!response.ok)
    throw new Error(`Model call failed: ${response.status} ${await response.text()}`)
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] }
  return body.choices?.[0]?.message?.content ?? ''
}

const review: ReviewItem[] = []
const edits: SmallEdit[] = []
let promptShown = false
for (const locale of locales) {
  const catalogue = catalogueOf(locale)
  const stale = planStale({ en, lock, locale, catalogue, prefixes, oldEnglish })
  edits.push(...stale.edits)
  const keys = pendingKeys(en, catalogue, prefixes, stale.redraft)
  if (keys.length === 0) continue
  const referenceCode = referenceLanguage(locale, SUPPORTED_LOCALES)
  const reference = referenceCode
    ? { code: referenceCode, catalogue: catalogueOf(referenceCode) }
    : undefined
  const guide = loadGuide(locale)
  const batches = batchKeys(keys)
  process.stdout.write(
    `${locale}: ${keys.length} key(s) in ${batches.length} batch(es), ${stale.redraft.length} of them stale\n`
  )
  if (dryRun) {
    if (!promptShown) {
      promptShown = true
      const items = batches[0].map((key) => ({
        key,
        en: en[key],
        reference: reference?.catalogue[key],
      }))
      const name = reference ? LANGUAGES[reference.code as SupportedLocale].english : undefined
      for (const message of buildPrompt(LANGUAGES[locale], guide, items, name)) {
        process.stdout.write(`--- ${message.role}\n${message.content}\n`)
      }
    }
    continue
  }
  const result = await translateLanguage({
    locale,
    en,
    keys,
    model: chat,
    guide,
    reference,
    existing: catalogue,
    onBatch: (done, total) => process.stdout.write(`  batch ${done}/${total}\n`),
  })
  const merged = withKeys(catalogue, result.accepted)
  // A new catalogue takes en.json's order.
  const ordered = Object.keys(catalogue).length
    ? merged
    : Object.fromEntries(
        Object.keys(en)
          .filter((k) => k in merged)
          .map((k) => [k, merged[k]])
      )
  writeCatalogue(locale, ordered)
  lock = recordSources(
    lock,
    en,
    everyLanguage,
    Object.keys(result.accepted).map((key) => ({ key, locale }))
  )
  writeLock(lock)
  review.push(...result.review)
  process.stdout.write(
    `  wrote ${Object.keys(result.accepted).length}, ${result.review.length} to review, ${result.warnings.length} warning(s)\n`
  )
  for (const warning of result.warnings)
    process.stdout.write(`  ${warning.key}: ${warning.message}\n`)
}

if (edits.length > 0) {
  const shown = new Map<string, string[]>()
  for (const edit of edits) shown.set(edit.key, [...(shown.get(edit.key) ?? []), edit.locale])
  const commands = [...shown].map(([key, langs]) => acceptCommand(key, langs, everyLanguage))
  process.stdout.write(
    `\n${edits.length} translation(s) whose English changed a little, to edit by hand:\n\n${formatEdits(edits)}\n\nThen accept the languages you edited:\n${commands.join('\n')}\n\n`
  )
  review.push(
    ...edits.map((edit) => ({
      locale: edit.locale,
      key: edit.key,
      en: edit.now,
      was: edit.was,
      translation: edit.translation,
      problems: ['the English changed a little: edit the translation, then accept it'],
    }))
  )
}

if (!dryRun) {
  writeFileSync(reviewPath, `${JSON.stringify(review, null, 2)}\n`)
  process.stdout.write(`${review.length} key(s) to review: ${reviewPath}\n`)
  if (review.length > 0) process.exit(1)
}
