/**
 * A customer's language, set for them: the MCP side of the REST API's
 * PATCH /users/{principalId} `language`.
 */
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { PrincipalId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { McpAuthContext } from '../types'
import { registerTool, jsonResult, WRITE } from './helpers'

export function registerPeopleTools(server: McpServer, auth: McpAuthContext) {
  registerTool<{ principalId: string; language: SupportedLocale | null }>(server, auth, {
    name: 'set_person_language',
    title: "Set a customer's language",
    permissions: [PERMISSIONS.PEOPLE_MANAGE],
    description: `Set a customer's language for them, as one of the product languages. It is stored as their chosen language, so their portal, widget and emails use it instead of the language they were detected in, until they or another change set it again. null clears it back to Automatic. Teammates set their own language; this changes customers only.

Returns the person's language: language and its source (chosen, detected or identity_provider), and the chosen and detected values behind it.

Example: set_person_language({ principalId: "principal_01abc...", language: "de" })`,
    schema: {
      principalId: z
        .string()
        .describe("The customer's principal TypeID (get_conversation gives visitorPrincipalId)"),
      language: z
        .enum(SUPPORTED_LOCALES)
        .nullable()
        .describe('A product language code (for example de, pt-br), or null for Automatic'),
    },
    annotations: { ...WRITE, idempotentHint: true },
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const { updatePortalUser } = await import('@/lib/server/domains/users/user.identify')
      const updated = await updatePortalUser(args.principalId as PrincipalId, {
        language: args.language,
      })
      return jsonResult({ principalId: updated.principalId, language: updated.language })
    },
  })
}
