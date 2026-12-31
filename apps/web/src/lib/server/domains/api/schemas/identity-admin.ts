import { resource } from './resource'
import {
  signInChanges,
  providerChanges,
  credentialChanges,
  mappingChanges,
  redirectChanges,
  signInDomain,
  enforceChanges,
} from '../identity-admin-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const s = z.string(),
  n = s.nullable(),
  b = z.boolean(),
  ok = z.object({ success: b })
const methods = z.object({
  openSignup: b,
  oauth: z.record(s, b),
  available: z.record(s, b),
  twoFactor: z.object({ required: b }),
})
const domain = z.object({
  id,
  providerId: id.nullable(),
  name: s,
  verifiedAt: n,
  enforced: b,
  record: z.object({ host: s, value: s }).nullable(),
})
const provider = z.object({
  id,
  registrationId: s,
  label: s,
  kind: n,
  enabled: b,
  configured: b,
  clientId: s,
  discoveryUrl: n,
  authorizationUrl: n,
  tokenUrl: n,
  userInfoUrl: n,
  jwksUri: n,
  issuer: n,
  scopes: n,
  prompt: n,
  tokenEndpointAuthMethod: n,
  idTokenNonce: n,
  autoCreateUsers: b,
  autoProvisionRole: n,
  showButton: b,
  claimMapping: z.record(s, z.unknown()).nullable(),
  redirectStyle: s,
  callbackPath: s,
  domains: z.array(domain),
  detailsChangedAt: n,
  lastSuccessfulTestAt: n,
  visibility: s,
  createdAt: s,
  logoUrl: n,
})

resource('/identity/methods', 'Identity', {
  get: { summary: 'Show configured and available sign-in methods', data: methods },
  patch: {
    summary: 'Change sign-in options, open signup or the two-factor requirement',
    description:
      'Refuses changes that would remove the last working sign-in method. Uses the same plan and lockout checks as the dashboard.',
    body: signInChanges,
    data: methods,
  },
})
resource('/identity/providers', 'Identity', {
  get: { summary: 'List identity providers and their linked domains', data: z.array(provider) },
  put: {
    summary: 'Create or update a provider by stable registration ID',
    description:
      'For a new registration use oidc_ followed by letters or digits. Set autoProvisionRole to user to keep new accounts off the team. Changing grants requires all affected permissions, including write:billing when granting billing. Set credentials separately.',
    body: providerChanges,
    data: provider,
  },
})
resource('/identity/providers/{identityProviderId}', 'Identity', {
  get: {
    summary: 'Inspect provider configuration, linked identity count and callback path',
    data: provider.extend({ linkedIdentities: z.number() }),
  },
  delete: {
    summary: 'Delete a provider and its linked domains after disconnecting its accounts',
    data: ok,
  },
})
resource('/identity/providers/{identityProviderId}/credentials', 'Identity', {
  put: {
    summary: 'Set a provider client secret from a file or stdin',
    description:
      'Send a JSON object containing clientSecret using --data @private.json or --data -. A successful change requires a new browser sign-in test before enforcement.',
    body: credentialChanges,
    data: ok,
  },
})
resource('/identity/providers/{identityProviderId}/mapping', 'Identity', {
  patch: {
    summary: 'Edit claims and role rules with an expected prior mapping',
    description:
      'Supply expectedClaimMapping from identity get-provider, including null on the first save. Role changes are checked against the key and the live actor.',
    body: mappingChanges,
    data: provider,
  },
})
resource('/identity/providers/{identityProviderId}/redirect-style', 'Identity', {
  put: {
    summary: 'Switch redirect URLs after registering the callback with your provider',
    body: redirectChanges,
    data: provider,
  },
})
resource('/identity/domains', 'Identity', {
  get: { summary: 'Inspect sign-in domains and pending DNS records', data: z.array(domain) },
})
resource('/identity/providers/{identityProviderId}/domains', 'Identity', {
  post: {
    summary: 'Attach a pending email domain to a provider',
    body: signInDomain,
    data: domain,
  },
})
resource('/identity/providers/{identityProviderId}/domains/{domainId}/verify', 'Identity', {
  post: {
    summary: 'Verify ownership for a specific sign-in provider and domain',
    data: z.object({
      verified: b,
      verifiedAt: s.optional(),
      via: s.optional(),
      reason: s.optional(),
    }),
  },
})
resource('/identity/domains/{domainId}', 'Identity', {
  patch: {
    summary: 'Require SSO for a verified domain after a test sign-in and recovery setup',
    body: enforceChanges,
    data: domain,
  },
  delete: { summary: 'Detach a sign-in domain and remove its enforcement', data: ok },
})
