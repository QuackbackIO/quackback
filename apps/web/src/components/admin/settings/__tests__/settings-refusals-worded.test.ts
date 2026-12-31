/**
 * A refusal the settings pages can meet reads in the teammate's language.
 * Every code the server code behind those pages throws is worded by the
 * client: in the shell's ERROR_CODE_MESSAGES, or by the page that branches on
 * it. A code with neither is listed below with the reason it never reaches a
 * teammate as a sentence. A new code with no words fails here instead of
 * showing the server's English to a German or Arabic teammate.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { describeError, ENGLISH_NOTICE_WORDS } from '@/lib/shared/describe-error'
import { ERROR_CODE_MESSAGES, ERROR_CODE_VALUE_NAMES } from '@/lib/shared/error-code-messages'
import {
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
  ValidationError,
  withRefusalValues,
} from '@/lib/shared/errors'
import { typedErrorSerializationAdapter } from '@/lib/shared/typed-error-serialization'
import { publicSyncResult, SyncRequestError } from '@/lib/server/integrations/sync/errors'

const SRC = join(__dirname, '../../../..')

/**
 * The server code behind each settings area: a file, or a folder read whole.
 * The API key services are left out: their server functions return each
 * refusal as a value the key dialogs word (`api-keys/key-messages.ts`).
 */
const SOURCES: Record<string, string[]> = {
  developers: [
    'lib/server/domains/webhooks/webhook.service.ts',
    'lib/server/domains/webhooks/webhook-event-access.ts',
    'lib/server/functions/webhooks.ts',
  ],
  // The data fields pages. CSV import refusals keep the API's English, with
  // the parser's detail (see routes/api/import).
  data: [
    'lib/server/domains/conversation-attributes/conversation-attribute.service.ts',
    'lib/server/domains/conversation-attributes/attribute-description-draft.service.ts',
    'lib/server/domains/conversation-attributes/attribute-preview.service.ts',
    'lib/server/domains/conversation-attributes/attribute-value-counts.service.ts',
    'lib/server/domains/attribute-definitions/attribute-definition.service.ts',
    'lib/server/domains/conversation/conversation-tag.service.ts',
    'lib/server/functions/conversation-attributes.ts',
    'lib/server/functions/conversation-tags.ts',
    'lib/server/functions/company-attributes.ts',
    'lib/server/functions/user-attributes.ts',
  ],
  // Settings > Changelog: its labels, settings and the subscriber import.
  changelog: [
    'lib/server/domains/changelog/changelog-category.service.ts',
    'lib/server/domains/changelog/changelog-subscription.service.ts',
    'lib/server/domains/settings/settings.changelog.ts',
    'lib/server/functions/changelog-categories.ts',
    'lib/server/functions/changelog-subscriptions.ts',
  ],
  // Settings > Office hours and SLA. An SLA policy's own refusals (a target
  // removed, a policy in use) return as values the page words.
  supportHours: [
    'lib/server/functions/sla.ts',
    'lib/server/domains/sla/sla-management.ts',
    'lib/server/domains/settings/settings.office-hours.ts',
  ],
  workflows: [
    'lib/server/domains/workflows/workflow.service.ts',
    'lib/server/domains/workflows/workflow-management.ts',
    'lib/server/domains/workflows/workflow-publication.ts',
  ],
  // Settings > Macros. Moderation and the status page settings save through
  // the autosave toast, and clearing the incident history is worded on the
  // page, so neither reads a sentence from its server code.
  macros: ['lib/server/domains/macros/macro.service.ts', 'lib/server/functions/macros.ts'],
  // Settings > Ticket statuses and Ticket types.
  tickets: [
    'lib/server/domains/tickets/ticket-status.service.ts',
    'lib/server/domains/tickets/ticket-type.service.ts',
    'lib/server/functions/ticket-types.ts',
    'lib/server/domains/settings/settings.tickets.ts',
  ],
  // The integrations pages: each provider's server code, the shared calls and
  // the integrations server code those calls reach. The Slack assistant card's
  // revision conflict is thrown by the AI agent settings, worded already.
  integrations: [
    'integrations',
    'lib/server/functions/integrations.ts',
    'lib/server/functions/integration-destinations.ts',
    'lib/server/functions/integration-sync.ts',
    'lib/server/functions/segment-integration.ts',
    'lib/server/functions/status-sync.ts',
    'lib/server/integrations/status-sync.ts',
    'lib/server/integrations/management.ts',
    'lib/server/integrations/direct-connection.ts',
    'lib/server/functions/platform-credentials.ts',
    'lib/server/functions/external-statuses.ts',
    'lib/server/integrations/destination.ts',
    'lib/server/integrations/sync',
    'lib/server/integrations/webhook-registration.ts',
  ],
}

/** Codes thrown there that no teammate reads as a sentence, and why. */
const NOT_WORDED: Record<string, string> = {
  VALIDATION_ERROR:
    'The catch-all for input the forms check before sending (a URL, an event, a name, an option label); its sentence differs at each site. A refusal a form cannot check first gets its own code.',
  DATABASE_ERROR: 'A failure on our side: the page shows the unexpected-error words.',
  NOT_FOUND:
    'Met only when another teammate deleted the record under the page. Every area shares the code with its own sentences, so its words belong to a pass over the whole shell.',
  CATEGORY_NOT_FOUND:
    'A changelog label another teammate deleted under the page, as with NOT_FOUND; the sentence names the id.',
  INVALID_OFFICE_HOURS_ID:
    'The SLA page never sends a schedule id; only API clients can, and they read the sentence.',
  TICKET_TYPE_CATEGORY_MISMATCH:
    'Thrown when a ticket is made with a type of another category (the inbox and the API), never from these pages.',
  STATUS_NOT_FOUND:
    'A ticket status another teammate deleted under the page, as with NOT_FOUND; the sentence names the id.',
  TICKET_TYPE_NOT_FOUND:
    'A ticket type another teammate deleted under the page, as with NOT_FOUND; the sentence names the id.',
  CANNOT_DELETE_IN_USE:
    'The ticket statuses page words it by code, with the count the server sends (refusalWords).',
  CANNOT_DELETE_DEFAULT:
    'The ticket statuses page words it by code (refusalWords); the page offers no delete for the default.',
  CANNOT_DELETE_LAST_IN_CATEGORY:
    'The ticket statuses page words it by code (refusalWords); the page disables delete for the last status.',
  FORBIDDEN: 'The page opens only for teammates who hold the permission the call checks.',
  NOT_SUPPORTED:
    'Status sync shows only for providers that support it; the code carries other sentences elsewhere.',
  UNKNOWN_INTEGRATION_TYPE: "A provider's page exists only for a known provider type.",
}

function sourceFiles(path: string): string[] {
  const full = join(SRC, path)
  if (!statSync(full).isDirectory()) return [full]
  return readdirSync(full).flatMap((name) =>
    name === '__tests__' ? [] : sourceFiles(join(path, name))
  )
}

/**
 * The code of the call whose opening parenthesis is at `open`, with the text
 * inside its quoted strings left out (a message naming `${status}` is not a
 * value).
 */
function callCode(source: string, open: number): string {
  let code = ''
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < source.length; i++) {
    const char = source[i]!
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }
    code += char
    if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '(') depth++
    else if (char === ')' && --depth === 0) return code
  }
  return code
}

interface ThrowSite {
  file: string
  code: string
  /** The code of the `withRefusalValues(...)` call around the error, when there is one. */
  valued: string | null
}

/** Each code a domain error is thrown with, with the file that throws it. */
function thrownCodes(paths: string[]): ThrowSite[] {
  return paths
    .flatMap(sourceFiles)
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
    .flatMap((path) => {
      const source = readFileSync(path, 'utf8')
      return [...source.matchAll(/new \w+Error\(\s*'([A-Z][A-Z_]+)'/g)].map((match) => {
        const wrap = /withRefusalValues\(\s*$/.exec(source.slice(0, match.index))
        return {
          file: relative(SRC, path),
          code: match[1]!,
          valued: wrap ? callCode(source, wrap.index + 'withRefusalValues'.length) : null,
        }
      })
    })
}

/** The `{name}` values a code's words need. */
function valueNames(code: string): string[] {
  const words = (ERROR_CODE_MESSAGES as Record<string, { defaultMessage: string }>)[code]
  return words ? [...words.defaultMessage.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!) : []
}

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })
const arabic = createIntl({ locale: 'ar', messages: ar as Record<string, string> })
const team = { team: true, online: true }

function wordsIn(intl: typeof german) {
  const placeholders = Object.fromEntries(ERROR_CODE_VALUE_NAMES.map((n) => [n, `{${n}}`]))
  const codes = Object.fromEntries(
    Object.entries(ERROR_CODE_MESSAGES).map(([code, message]) => [
      code,
      intl.formatMessage(message, placeholders),
    ])
  )
  return { ...ENGLISH_NOTICE_WORDS, codes }
}

const germanWords = () => wordsIn(german)

/** The error as the browser receives it, after the wire. */
function overTheWire(error: Error): unknown {
  const adapter = typedErrorSerializationAdapter as unknown as {
    toSerializable: (e: unknown) => unknown
    fromSerializable: (w: unknown) => unknown
  }
  return adapter.fromSerializable(JSON.parse(JSON.stringify(adapter.toSerializable(error))))
}

describe('the settings pages’ refusals', () => {
  for (const [area, paths] of Object.entries(SOURCES)) {
    it(`are all worded in the ${area} area`, () => {
      const found = thrownCodes(paths)
      expect(found.length).toBeGreaterThan(0)
      const unworded = found.filter(
        ({ code }) => !Object.hasOwn(ERROR_CODE_MESSAGES, code) && !NOT_WORDED[code]
      )
      expect(unworded).toEqual([])
    })

    // Words that name a value are dropped for the server's English when the
    // refusal arrives without it. Each name must be a key of the values.
    it(`carry the values their words name in the ${area} area`, () => {
      const unvalued = thrownCodes(paths)
        .map((site) => ({
          ...site,
          missing: valueNames(site.code).filter(
            (name) => !site.valued || !new RegExp(`[{,]\\s*${name}\\s*[:,}]`).test(site.valued)
          ),
        }))
        .filter((site) => site.missing.length > 0)
        .map(({ file, code, missing }) => ({ file, code, missing }))
      expect(unvalued).toEqual([])
    })
  }

  it('are read from the throw site, the code first', () => {
    const codes = thrownCodes(SOURCES.developers!).map((found) => found.code)
    expect(codes).toEqual(
      expect.arrayContaining(['WEBHOOK_LIMIT_REACHED', 'WEBHOOK_URL_NOT_ALLOWED'])
    )
  })

  it.each([german, arabic])(
    'explains a competing ticket type default change in the teammate language',
    (intl) => {
      const error = new ConflictError('TICKET_TYPE_DEFAULT_CHANGED', 'Server fallback')
      const result = describeError(overTheWire(error), 'x', team, wordsIn(intl))
      expect(result.title).toBe(intl.messages['automation.agent.save.conflict'])
      expect(result.title).not.toBe('Server fallback')
    }
  )

  it.each([german, arabic])(
    'explains a missing workflow selection in the teammate language',
    (intl) => {
      const error = new ValidationError(
        'WORKFLOW_SETUP_REQUIRED',
        'Choose a team for each assignment.'
      )
      const result = describeError(overTheWire(error), 'x', team, wordsIn(intl))
      expect(result.title).toBe(intl.messages['admin.shell.errorNotice.code.workflowSetupRequired'])
    }
  )

  it.each([german, arabic])(
    'names the missing dropdown and uses the same wording as the empty operator',
    (intl) => {
      const field = 'Support {event} · Équipe $&'
      const error = withRefusalValues(
        new ValidationError('WORKFLOW_OPTION_REQUIRED', 'Choose an option.'),
        { field }
      )
      const { title } = describeError(overTheWire(error), 'x', team, wordsIn(intl))
      expect(title).toContain(field)
      expect(title).toContain(intl.messages['admin.automation.graph.operator.isEmpty'])
      expect(title).not.toContain('{field}')
    }
  )

  it.each([german, arabic])(
    'explains a refused workflow reorder in the teammate language',
    (intl) => {
      const messages = wordsIn(intl)
      const error = new ValidationError('WORKFLOW_CLASS_MISMATCH', 'Server fallback')
      const result = describeError(overTheWire(error), 'x', team, messages)
      expect(result.title).toBe(intl.messages['admin.shell.errorNotice.code.workflowGroupChanged'])
      expect(result.title).not.toBe('Server fallback')
    }
  )

  it.each([german, arabic])(
    'keeps the builder explanation separate from the conversation preview prompt',
    (intl) => {
      const messages = wordsIn(intl)
      const reason = 'A status workflow runs in the background.'
      const builder = new ValidationError('WORKFLOW_SUBJECT_MISMATCH', reason)
      const preview = new ValidationError('WORKFLOW_CONVERSATION_REQUIRED', 'Server fallback')
      expect(describeError(overTheWire(builder), 'x', team, messages).title).toBe(reason)
      expect(describeError(overTheWire(preview), 'x', team, messages).title).toBe(
        intl.messages['admin.shell.errorNotice.code.workflowSubject']
      )
    }
  )

  it('read in German with the values the server sent', () => {
    const limit = withRefusalValues(
      new ValidationError('WEBHOOK_LIMIT_REACHED', 'Maximum of 25 webhooks allowed per workspace'),
      { max: 25 }
    )
    expect(describeError(overTheWire(limit), 'x', team, germanWords()).title).toBe(
      'Pro Workspace sind höchstens 25 Webhooks erlaubt'
    )
    const event = withRefusalValues(
      new ForbiddenError('WEBHOOK_EVENT_NOT_ALLOWED', "Subscribing to 'ticket.created' requires"),
      { event: 'ticket.created' }
    )
    expect(describeError(overTheWire(event), 'x', team, germanWords()).title).toBe(
      'Um ticket.created zu abonnieren, brauchst du Zugriff, den du nicht hast'
    )
  })

  it("read in German with the automations' own names", () => {
    const inUse = withRefusalValues(
      new ValidationError('TAG_IN_USE', 'This tag is used by workflow "Route VIPs".'),
      { names: '"Route VIPs"' }
    )
    expect(describeError(overTheWire(inUse), 'x', team, germanWords()).title).toBe(
      'Dieser Tag wird von diesen Automatisierungen verwendet: "Route VIPs". Passe sie zuerst an.'
    )
  })

  it("read in German with the boards' own names when a segment is in use", () => {
    const inUse = withRefusalValues(
      new ConflictError('SEGMENT_IN_USE', 'This segment controls access to these boards: "Acme".'),
      { names: '"Acme"' }
    )
    expect(describeError(overTheWire(inUse), 'x', team, germanWords()).title).toBe(
      'Dieses Segment steuert den Zugriff auf diese Boards: "Acme". Entferne es zuerst aus diesen Boards.'
    )
  })

  it('read in German with the saved options the server named', () => {
    const kept = withRefusalValues(
      new ValidationError('OPTIONS_CANNOT_BE_REMOVED', 'Saved options cannot be removed'),
      { names: 'Beta' }
    )
    expect(describeError(overTheWire(kept), 'x', team, germanWords()).title).toBe(
      'Gespeicherte Optionen können nicht entfernt werden, weil Unterhaltungen sie verwenden können: Beta. Benenne sie stattdessen um.'
    )
  })

  it('read in German with the status and host the server sent', () => {
    const failed = withRefusalValues(
      new ValidationError('CONNECTION_TEST_FAILED', 'Webhook test failed: HTTP 404'),
      { status: 404 }
    )
    expect(describeError(overTheWire(failed), 'x', team, germanWords()).title).toBe(
      'Der Verbindungstest ist fehlgeschlagen (HTTP 404). Prüfe die Angaben und versuch es erneut.'
    )
    const host = withRefusalValues(
      new ValidationError('INVALID_WEBHOOK_URL', 'Webhook URL must be a hooks.zapier.com URL'),
      { host: 'hooks.zapier.com' }
    )
    expect(describeError(overTheWire(host), 'x', team, germanWords()).title).toBe(
      'Die Webhook-URL muss eine hooks.zapier.com-URL sein'
    )
  })

  it('read in German from a refusal on our side, a provider request that failed', () => {
    const failed = withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        'Failed to list Linear teams: HTTP 502'
      ),
      { status: 502 }
    )
    expect(describeError(overTheWire(failed), 'x', team, germanWords()).title).toBe(
      'Die Anfrage an den Anbieter ist fehlgeschlagen (HTTP 502). Versuch es erneut.'
    )
  })

  it('read in German and Arabic in the sync history, each by its own code', async () => {
    // Every refusal the history's own checks raise; SYNC_REQUEST_FAILED is a
    // failure on our side, worded with the other shared codes.
    const codes = thrownCodes(['lib/server/integrations/sync'])
      .map((site) => site.code)
      .filter((code) => code !== 'SYNC_REQUEST_FAILED')
    expect(new Set(codes).size).toBe(12)
    for (const code of new Set(codes)) {
      const english = (ERROR_CODE_MESSAGES as Record<string, { defaultMessage: string }>)[code]!
        .defaultMessage
      const refused: Error = await publicSyncResult<never>(() => {
        throw new SyncRequestError(code as SyncRequestError['code'], english)
      }).catch((error: Error) => error)
      for (const [intl, locale] of [
        [german, 'de'],
        [arabic, 'ar'],
      ] as const) {
        const title = describeError(overTheWire(refused), 'x', team, wordsIn(intl)).title
        expect(title, `${locale} ${code}`).toBe(
          intl.formatMessage(
            (ERROR_CODE_MESSAGES as Record<string, { id: string; defaultMessage: string }>)[code]!
          )
        )
        expect(title, `${locale} ${code}`).not.toBe(english)
      }
    }
  })

  it('stay off the chunk every page loads', () => {
    // Only `import type` and on-demand `import()` may reach the code words.
    const staticImports = sourceFiles('.')
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .filter((path) =>
        [...readFileSync(path, 'utf8').matchAll(/^import ([\s\S]*?) from '([^']+)'/gm)].some(
          ([, names, from]) =>
            from === '@/lib/shared/error-code-messages' && !names!.startsWith('type ')
        )
      )
      .map((path) => relative(SRC, path))
    expect(staticImports).toEqual([])
  })

  it('word a refused ticket status delete in German, with the count the server sent', async () => {
    const { refusalWords } = await import('@/components/admin/settings/tickets/ticket-words')
    const inUse = withRefusalValues(
      new ForbiddenError('CANNOT_DELETE_IN_USE', 'Cannot delete status. 3 ticket(s) use it.'),
      { count: 3 }
    )
    expect(refusalWords(german, overTheWire(inUse))).toBe(
      'Status kann nicht gelöscht werden. 3 Tickets verwenden ihn. Ordne sie zuerst neu zu.'
    )
    expect(
      refusalWords(arabic, overTheWire(new ForbiddenError('CANNOT_DELETE_DEFAULT', 'x')))
    ).toBe('لا يمكن حذف الحالة الافتراضية. اجعل حالة أخرى افتراضية أولًا.')
  })
})
