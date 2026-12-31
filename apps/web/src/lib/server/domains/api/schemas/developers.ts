import { resource } from './resource'
import {
  developerPatch,
  personalKeyPolicy,
  socialCredentials,
  socialProvider,
} from '../developers-contract'
import { z } from 'zod'
const s = z.string(),
  b = z.boolean()
const widget = z.object({ instanceUrl: s, sdkUrl: s })
const config = z.object({ mcpEnabled: b, oauthDynamicClientRegistrationEnabled: b })
const enabled = z.object({ enabled: b }),
  success = z.object({ success: b })

resource('/developers', 'Developers', {
  get: { summary: 'Show MCP and OAuth client registration settings', data: config },
  patch: {
    summary: 'Change MCP availability or new OAuth client registration',
    description:
      'Disabling client registration keeps existing registrations working. Enabling MCP requires the workspace plan to include it.',
    body: developerPatch,
    data: config,
  },
})
resource('/keys/policy', 'API keys', {
  get: { summary: 'Check whether teammates can create personal keys', data: enabled },
  put: {
    summary: 'Allow or prevent new personal keys',
    description: 'Existing personal keys work until revoked or expired.',
    body: personalKeyPolicy,
    data: enabled,
  },
})
resource('/identity/oauth', 'Identity', {
  get: {
    summary: 'List built-in social providers, setup fields and credential status',
    data: z.array(
      z.object({
        provider: s,
        name: s,
        configured: b,
        managed: b,
        callbackPath: s,
        fields: z.array(z.object({ key: s, sensitive: b, required: b })),
      })
    ),
  },
  put: {
    summary: 'Set built-in sign-in credentials from a private JSON file or stdin',
    description:
      'Supply provider and credentials containing clientId, clientSecret and the provider-specific fields. See identity oauth for callback paths. Enable the provider separately with identity update.',
    body: socialCredentials,
    data: success,
  },
  delete: {
    summary: "Remove a built-in provider's credentials and disable its sign-in method",
    body: socialProvider,
    data: success,
  },
})
resource('/widget/pair', 'Widget', {
  post: {
    summary: 'Mint a short-lived code for installing the widget',
    description:
      'A successful redemption enables the widget and returns its signing secret. The pairing code is private. Use the saved file on the server only.',
    data: widget.extend({ code: s, expiresInSeconds: z.number(), maxUses: z.number() }),
  },
})
resource('/widget/secret', 'Widget', {
  post: {
    summary: 'Get or initialize the widget signing secret in a private file',
    description:
      'For server-side identification only. Keep this file out of browser bundles, source control and logs.',
    data: widget.extend({ signingSecret: s }),
  },
})
resource('/widget/secret/rotate', 'Widget', {
  post: {
    summary: 'Replace the widget signing secret and retire outstanding pairing codes',
    description: 'Update the server signing widget identities immediately after rotation.',
    data: widget.extend({ signingSecret: s }),
  },
})
