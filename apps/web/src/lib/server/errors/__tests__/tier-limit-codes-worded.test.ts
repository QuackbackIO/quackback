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
import { describeError, ENGLISH_NOTICE_WORDS } from '@/lib/shared/describe-error'
import { ERROR_CODE_MESSAGES, ERROR_CODE_VALUE_NAMES } from '@/lib/shared/error-code-messages'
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

/**
 * The object literal that opens at `start` (a `{`), to its matching brace. A
 * message such as `limit (${max}).` holds braces of its own, so the first `})`
 * is not always the end.
 */
function objectAt(text: string, start: number): string {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  throw new Error(`unclosed payload at ${start}`)
}

/** The code of each tier-limit payload in one file (TIER_LIMIT_EXCEEDED when it names none). */
function payloadCodes(text: string): string[] {
  const opener = /extends TierLimitError\b/.test(text)
    ? /(?:new TierLimitError|super)\(\{/g
    : /new TierLimitError\(\{/g
  return [...text.matchAll(opener)].map((match) => {
    const body = objectAt(text, match.index + match[0].length - 1)
    const plain = body.replace(/\$\{[^}]*\}/g, '')
    return /\bcode:\s*'([A-Z_]+)'/.exec(plain)?.[1] ?? 'TIER_LIMIT_EXCEEDED'
  })
}

/** Each tier-limit payload in the server source, with the code it throws. */
function tierLimitCodes(): Array<{ file: string; code: string }> {
  return serverFiles(SERVER).flatMap((path) =>
    payloadCodes(readFileSync(path, 'utf8')).map((code) => ({ file: relative(SRC, path), code }))
  )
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

  it('are read whole, a code after a message with values included', () => {
    const text =
      "throw new TierLimitError({ limit: 'x', message: `cap (${max}).`, code: 'LATE_CODE' })"
    expect(payloadCodes(text)).toEqual(['LATE_CODE'])
    expect(payloadCodes("new TierLimitError({ limit: 'x', message: `(${n})` })")).toEqual([
      'TIER_LIMIT_EXCEEDED',
    ])
    const codes = tierLimitCodes().map((found) => found.code)
    expect(codes).toEqual(
      expect.arrayContaining(['SEAT_LIMIT', 'CUSTOM_ROLES_LOCKED', 'HC_LOCALE_LIMIT'])
    )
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

  it('without a code of their own read as something the plan does not allow', () => {
    // The shared code covers caps, feature gates and monthly meters alike.
    for (const limit of ['maxBoards', 'features.webhooks', 'emailsPerMonth']) {
      const refused = new TierLimitError({ limit, message: 'English' })
      expect(describeError(overTheWire(refused), 'x', team, germanWords()).title).toBe(
        'Dein Tarif erlaubt das nicht. Upgrade deinen Tarif, um fortzufahren.'
      )
    }
  })

  it("keep the server's sentence when the words name a value it did not send", () => {
    const refused = Object.assign(new Error('As sent'), { code: 'HC_LOCALE_LIMIT' })
    expect(describeError(refused, 'x', team, germanWords()).title).toBe('As sent')
  })
})
