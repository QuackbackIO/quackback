/**
 * A failed save on the integrations pages reads in the teammate's language.
 * The pages word the failure through `errorText`, never the error's own
 * message: a dropped request, a refusal or a validation list would otherwise
 * show its English. The refusals these pages can meet are worded by code.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { describeError, ENGLISH_NOTICE_WORDS } from '@/lib/shared/describe-error'
import {
  ERROR_CODE_MESSAGES,
  ERROR_CODE_VALUE_NAMES,
  type ErrorCode,
} from '@/lib/shared/error-code-messages'

const SRC = join(__dirname, '../../../../..')
const german = createIntl({ locale: 'de', messages: de as Record<string, string> })
const team = { team: true, online: true }

/** Folders whose components show a failed save: the shared parts and each provider's panels. */
const AREAS = ['components/admin/settings/integrations', 'integrations']

/**
 * Text from outside the workspace's own calls, shown as written: a sync
 * attempt's or a link request's error comes from the provider.
 */
const SHOWN_AS_WRITTEN = ['components/admin/settings/integrations/integration-sync-history.tsx']

function components(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : components(path)
    return name.endsWith('.tsx') ? [path] : []
  })
}

/** Codes the integrations pages' calls refuse with. */
const INTEGRATION_CODES: ErrorCode[] = [
  'INTEGRATION_NOT_FOUND',
  'INTEGRATION_NOT_ACTIVE',
  'INTEGRATION_RECONNECTED',
  'INTEGRATION_RECONNECT_REQUIRED',
  'INTEGRATION_UNAVAILABLE',
  'INVALID_DESTINATION',
  'STATUS_SYNC_WEBHOOK_EXISTS',
  'SYNC_INVALID_MAPPING',
  'SYNC_USE_BOARD_RULES',
  'SYNC_ALREADY_ENABLED',
  'CREDENTIAL_URL_NOT_PUBLIC',
  'INTEGRATION_TARGET_REQUIRED',
  'LINEAR_ADMIN_REQUIRED',
  'SLACK_RECONNECT_REQUIRED',
  'SLACK_ROUTING_NOT_REGISTERED',
  'ASSISTANT_CONFIG_REVISION_CONFLICT',
]

/**
 * An error's own message read off a variable (`error.message`, `err?.message`)
 * or off an expression (`(save.error ?? query.error)?.message`).
 */
const RAW_MESSAGE = /(\b(error|err|e)|\))\??\.message\b/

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

describe('a failed save on the integrations pages', () => {
  it("never shows the error's own message", () => {
    const raw = AREAS.flatMap((area) => components(join(SRC, area)))
      .map((path) => relative(SRC, path))
      .filter((path) => !path.startsWith('integrations/') || path.includes('/ui/'))
      .filter((path) => !SHOWN_AS_WRITTEN.includes(path))
      .flatMap((path) =>
        readFileSync(join(SRC, path), 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${path}:${i + 1}` }))
          .filter(({ line }) => RAW_MESSAGE.test(line))
          .map(({ at }) => at)
      )
    expect(raw).toEqual([])
  })

  it('spots a message read off an expression', () => {
    expect(RAW_MESSAGE.test('{(save.error ?? query.error)?.message}')).toBe(true)
    expect(RAW_MESSAGE.test('setError(err.message)')).toBe(true)
    expect(RAW_MESSAGE.test("errorText(error, 'x')")).toBe(false)
  })

  it('gives an action specific to the blocked change', () => {
    const text = (code: ErrorCode) => ERROR_CODE_MESSAGES[code].defaultMessage
    expect(text('INTEGRATION_RECONNECTED')).toMatch(/check the settings/i)
    expect(text('INTEGRATION_RECONNECTED')).not.toMatch(/disconnect/i)
    expect(text('STATUS_SYNC_WEBHOOK_EXISTS')).toMatch(/check it with the provider/i)
    expect(text('STATUS_SYNC_WEBHOOK_EXISTS')).not.toMatch(/turn.*off/i)
    expect(text('SYNC_ALREADY_ENABLED')).toMatch(/already on/i)
    expect(text('SYNC_USE_BOARD_RULES')).toMatch(/board rules/i)
    expect(text('SYNC_INVALID_MAPPING')).toMatch(/active workspace statuses/i)
  })
  it('reads a refusal in German whatever English the server sent', () => {
    const words = germanWords()
    for (const code of INTEGRATION_CODES) {
      const refused = Object.assign(new Error('Some other English'), { code, statusCode: 400 })
      expect(describeError(refused, 'x', team, words).title, code).toBe(
        de[ERROR_CODE_MESSAGES[code].id as keyof typeof de]
      )
    }
  })
})
