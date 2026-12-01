/**
 * A plan cap refusal reaches a teammate's page in their language. Every code
 * a TierLimitError is thrown with (TIER_LIMIT_EXCEEDED when it names none) is
 * worded by the client: in the shell's ERROR_CODE_MESSAGES, or by the page
 * that branches on it. A new tier-limit code with no words fails here instead
 * of showing the server's English sentence to a German or Arabic teammate.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import {
  describeError,
  ENGLISH_NOTICE_WORDS,
  ERROR_CODE_MESSAGES,
  ERROR_CODE_VALUE_NAMES,
} from '@/lib/shared/describe-error'
import { TierLimitError } from '../tier-limit-error'
import { typedErrorSerializationAdapter } from '@/lib/shared/typed-error-serialization'

const SRC = join(__dirname, '../../../..')
const SERVER = join(SRC, 'lib/server')

/** Codes a page words itself, with a file that branches on the code. */
const WORDED_BY_PAGE: Record<string, string> = {
  SEAT_LIMIT: 'components/admin/settings/team/change-role-dialog.tsx',
}

function serverFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : serverFiles(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

/** Each tier-limit payload in the server source, with the code it throws. */
function tierLimitCodes(): Array<{ file: string; code: string }> {
  const found: Array<{ file: string; code: string }> = []
  for (const path of serverFiles(SERVER)) {
    const text = readFileSync(path, 'utf8')
    const payloads = [
      ...text.matchAll(/new TierLimitError\(\{([\s\S]*?)\}\)/g),
      ...(/extends TierLimitError\b/.test(text) ? text.matchAll(/super\(\{([\s\S]*?)\}\)/g) : []),
    ]
    for (const [, body] of payloads) {
      const code = /\bcode:\s*'([A-Z_]+)'/.exec(body!)?.[1] ?? 'TIER_LIMIT_EXCEEDED'
      found.push({ file: relative(SRC, path), code })
    }
  }
  return found
}

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })
const team = { team: true, online: true }

function germanWords() {
  const placeholders = Object.fromEntries(ERROR_CODE_VALUE_NAMES.map((n) => [n, `{${n}}`]))
  const codes = Object.fromEntries(
    Object.entries(ERROR_CODE_MESSAGES).map(([code, message]) => [
      code,
      german.formatMessage(message, placeholders),
    ])
  )
  return { ...ENGLISH_NOTICE_WORDS, codes }
}

/** The error as the browser receives it, after the wire. */
function overTheWire(error: TierLimitError): unknown {
  const adapter = typedErrorSerializationAdapter as unknown as {
    toSerializable: (e: unknown) => unknown
    fromSerializable: (w: unknown) => unknown
  }
  return adapter.fromSerializable(JSON.parse(JSON.stringify(adapter.toSerializable(error))))
}

describe('tier-limit refusals', () => {
  it('are all worded by the client', () => {
    const found = tierLimitCodes()
    expect(found.length).toBeGreaterThan(5)
    const unworded = found.filter(
      ({ code }) => !Object.hasOwn(ERROR_CODE_MESSAGES, code) && !WORDED_BY_PAGE[code]
    )
    expect(unworded).toEqual([])
  })

  it('worded by a page are branched on there', () => {
    for (const [code, file] of Object.entries(WORDED_BY_PAGE)) {
      expect(readFileSync(join(SRC, file), 'utf8')).toContain(`'${code}'`)
    }
  })

  it('read in German with the cap the server sent, whatever its English', () => {
    const refused = new TierLimitError({
      limit: 'maxHelpCenterLocales',
      code: 'HC_LOCALE_LIMIT',
      max: 3,
      message: 'Some other English',
    })
    expect(describeError(overTheWire(refused), 'x', team, germanWords()).title).toBe(
      'Du hast das Limit deines Tarifs für Hilfe-Center-Sprachen erreicht (3). Upgrade deinen Tarif für mehr.'
    )
  })

  it('without a code of their own read as a plan limit', () => {
    const refused = new TierLimitError({ limit: 'maxBoards', max: 2, message: 'English' })
    expect(describeError(overTheWire(refused), 'x', team, germanWords()).title).toBe(
      'Du hast ein Limit deines Tarifs erreicht. Upgrade deinen Tarif für mehr.'
    )
  })

  it("keep the server's sentence when the words name a value it did not send", () => {
    const refused = Object.assign(new Error('As sent'), { code: 'HC_LOCALE_LIMIT' })
    expect(describeError(refused, 'x', team, germanWords()).title).toBe('As sent')
  })
})
