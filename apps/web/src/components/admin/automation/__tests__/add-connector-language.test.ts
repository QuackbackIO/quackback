import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { connectorIssueText } from '../connectors/add-connector-dialog'
import {
  CONNECTOR_BEARER_TOKEN_MAX_LENGTH,
  connectorCreateInputSchema,
} from '@/lib/shared/assistant/connectors'

const german = createIntl({ locale: 'de', messages: de })
const arabic = createIntl({ locale: 'ar', messages: ar })
const english = createIntl({ locale: 'en', messages: {} })

/** The field the form's check refuses first, as the dialog reads it. */
function refusedField(input: Record<string, unknown>): PropertyKey | undefined {
  const parsed = connectorCreateInputSchema.safeParse({
    name: 'Docs',
    url: 'https://mcp.example.com',
    authMode: 'none',
    assignments: { agent: true, copilot: true },
    ...input,
  })
  expect(parsed.success).toBe(false)
  return parsed.success ? undefined : parsed.error.issues[0]?.path[0]
}

describe('the Add connector form words its checks in the page language', () => {
  it('names the field to fix, from the form check itself', () => {
    expect(connectorIssueText(german, refusedField({ name: '' }))).toBe(
      de['admin.automation.addConnector.nameInvalid'].replace('{max, number}', '80')
    )
    expect(connectorIssueText(german, refusedField({ url: 'http://mcp.example.com' }))).toBe(
      de['admin.automation.addConnector.urlInvalid']
    )
    expect(
      connectorIssueText(
        arabic,
        refusedField({
          authMode: 'bearer',
          bearerToken: 'x'.repeat(CONNECTOR_BEARER_TOKEN_MAX_LENGTH + 1),
        })
      )
    ).toBe(ar['admin.automation.addConnector.tokenInvalid'])
  })

  it('falls back to a general line for any other field', () => {
    expect(connectorIssueText(german, 'assignments')).toBe(
      de['admin.automation.addConnector.invalid']
    )
  })

  it('reads in English for an English teammate', () => {
    expect(connectorIssueText(english, 'url')).toBe('Enter an HTTPS MCP server URL')
    expect(connectorIssueText(english, 'name')).toBe('Enter a name of up to 80 characters.')
  })
})
