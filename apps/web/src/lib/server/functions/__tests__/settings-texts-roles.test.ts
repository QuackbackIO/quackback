/** Each page's texts are read and drafted under that page's own permission. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = ['settings-texts.ts', 'settings-texts-drafts.ts', 'copilot-languages.ts']
  .map((file) => readFileSync(join(import.meta.dirname, '..', file), 'utf-8'))
  .join('\n')

const permissions = Object.fromEntries(
  [
    ...source.matchAll(
      /export const (\w+Fn)\s*=\s*createServerFn[\s\S]*?requireAuth\(\{ permission: PERMISSIONS\.(\w+)/g
    ),
  ].map(([, fn, permission]) => [fn, permission])
)

describe('settings text server functions', () => {
  it('each ask for the permission of the page they serve', () => {
    expect(permissions).toEqual({
      getHelpCenterTextLanguagesFn: 'HELP_CENTER_MANAGE',
      draftHelpCenterTextsFn: 'HELP_CENTER_MANAGE',
      getMessengerTextLanguagesFn: 'SETTINGS_MANAGE',
      draftMessengerTextsFn: 'SETTINGS_MANAGE',
      getCopilotLanguagesFn: 'COPILOT_USE',
    })
  })
})
