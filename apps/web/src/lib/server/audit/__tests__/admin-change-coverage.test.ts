/**
 * Every server function that changes a webhook, an integration, a stored
 * credential, an API key, email sending or a domain writes an audit row.
 *
 * The scan reads the source: each POST server function in these areas must be
 * listed below, either with the audit events its handler writes or with the
 * reason it writes none. A function added to one of these files fails the
 * scan until it is listed, so a new change cannot ship without a decision
 * about its audit row. What each row holds is asserted by the behaviour tests
 * beside each function.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../../../..')
const FUNCTIONS_DIR = join(SRC, 'lib/server/functions')
const INTEGRATIONS_DIR = join(SRC, 'integrations')

/** Server function files in the audited areas, by file name. */
const AREA_FILE =
  /webhook|integration|credential|api-key|cli-login|key-policy|domain|channel-account|connector/

type Expectation =
  /** The handler writes these events itself. */
  | {
      events: readonly string[]
      loginAction?: 'saveLoginCredentials' | 'removeLoginCredentials'
      emailAction?: string
    }
  /** A personal key is recorded at issuance, including after browser approval. */
  | { personalKey: 'direct' | 'approval' }
  /** The handler connects through saveIntegration, which writes integration.connected. */
  | { connects: true }
  /** The handler changes no configuration in these areas; the reason says why. */
  | { exempt: string }

const READ_ONLY = 'Reads from the provider; POST only to carry a request body.'

const EXPECTED: Record<string, Expectation> = {
  'lib/server/functions/webhooks.ts#createWebhookFn': { events: ['webhook.created'] },
  'lib/server/functions/webhooks.ts#updateWebhookFn': { events: ['webhook.updated'] },
  'lib/server/functions/webhooks.ts#deleteWebhookFn': { events: ['webhook.deleted'] },
  'lib/server/functions/webhooks.ts#rotateWebhookSecretFn': { events: ['webhook.secret_rotated'] },

  'lib/server/functions/integrations.ts#updateIntegrationFn': { events: ['integration.updated'] },
  'lib/server/functions/integrations.ts#deleteIntegrationFn': {
    events: ['integration.disconnected'],
  },
  'lib/server/functions/integrations.ts#addNotificationChannelFn': {
    events: ['integration.channel.added'],
  },
  'lib/server/functions/integrations.ts#updateNotificationChannelFn': {
    events: ['integration.channel.updated'],
  },
  'lib/server/functions/integrations.ts#removeNotificationChannelFn': {
    events: ['integration.channel.removed'],
  },
  'lib/server/functions/segment-integration.ts#saveSegmentConnectionFn': { connects: true },
  'lib/server/functions/integration-destinations.ts#fetchIntegrationDestinationsFn': {
    exempt: READ_ONLY,
  },
  'lib/server/functions/integration-destinations.ts#addIntegrationDestinationFn': {
    events: ['integration.destination.added'],
  },
  'lib/server/functions/integration-destinations.ts#removeIntegrationDestinationFn': {
    events: ['integration.destination.removed'],
  },
  'lib/server/functions/integration-destinations.ts#setIntegrationDestinationEnabledFn': {
    events: ['integration.updated'],
  },
  'lib/server/functions/integration-destinations.ts#setIntegrationDestinationConfigFn': {
    events: ['integration.updated'],
  },
  'lib/server/functions/integration-destinations.ts#setIntegrationDestinationTicketIssuesFn': {
    events: ['integration.updated'],
  },
  'lib/server/functions/integration-destinations.ts#reconnectIntegrationDestinationFn': {
    exempt: 'Registers the repository webhook again and clears its error; no setting changes.',
  },
  'lib/server/functions/integration-user-mappings.ts#upsertIntegrationUserMappingFn': {
    events: ['integration.user_mapping.added'],
  },
  'lib/server/functions/integration-user-mappings.ts#deleteIntegrationUserMappingFn': {
    events: ['integration.user_mapping.removed'],
  },
  'lib/server/functions/integration-sync.ts#recoverIntegrationSyncFn': {
    exempt: 'Retries or skips one failed sync item; no setting changes.',
  },

  'lib/server/functions/platform-credentials.ts#savePlatformCredentialsFn': {
    events: ['platform_credentials.saved'],
  },
  'lib/server/functions/platform-credentials.ts#deletePlatformCredentialsFn': {
    events: ['platform_credentials.deleted'],
  },
  'lib/server/functions/auth-provider-credentials.ts#saveAuthProviderCredentialsFn': {
    events: ['auth_provider.credentials.saved'],
    loginAction: 'saveLoginCredentials',
  },
  'lib/server/functions/auth-provider-credentials.ts#deleteAuthProviderCredentialsFn': {
    events: ['auth_provider.credentials.deleted'],
    loginAction: 'removeLoginCredentials',
  },

  'lib/server/functions/api-keys.ts#createApiKeyFn': { events: ['api_key.created'] },
  'lib/server/functions/api-keys.ts#updateApiKeyFn': { events: ['api_key.updated'] },
  'lib/server/functions/api-keys.ts#rotateApiKeyFn': { events: ['api_key.rotated'] },
  'lib/server/functions/api-keys.ts#revokeApiKeyFn': { events: ['api_key.revoked'] },
  'lib/server/functions/api-keys.ts#setWorkspaceKeyRoleFn': { events: ['api_key.role_changed'] },
  'lib/server/functions/personal-api-keys.ts#createMyApiKeyFn': { personalKey: 'direct' },
  'lib/server/functions/cli-login.ts#previewCliLoginFn': {
    exempt: 'Reads a pending request. POST keeps the login code out of the URL.',
  },
  'lib/server/functions/cli-login.ts#approveCliLoginFn': { personalKey: 'approval' },
  'lib/server/functions/personal-api-keys.ts#renameMyApiKeyFn': { events: ['api_key.updated'] },
  'lib/server/functions/personal-api-keys.ts#rotateMyApiKeyFn': { events: ['api_key.rotated'] },
  'lib/server/functions/personal-api-keys.ts#revokeMyApiKeyFn': { events: ['api_key.revoked'] },
  'lib/server/functions/personal-key-policy.ts#setPersonalKeyPolicyFn': {
    events: ['api_key.personal_policy.changed'],
  },

  'lib/server/functions/channel-accounts.ts#createInboundRouteFn': {
    emailAction: 'createInboundRoute',
    events: ['email.inbound_forwarding.set'],
  },
  'lib/server/functions/channel-accounts.ts#clearInboundForwardingFn': {
    emailAction: 'clearForwarding',
    events: ['email.inbound_forwarding.cleared'],
  },
  'lib/server/functions/channel-accounts.ts#updateInboundTrustFn': {
    emailAction: 'setTrust',
    events: ['email.inbound_trust.changed'],
  },
  'lib/server/functions/channel-accounts.ts#createSendingAddressFn': {
    emailAction: 'createSendingAddress',
    events: ['email.sending_address.added'],
  },
  'lib/server/functions/channel-accounts.ts#updateSendingAddressNameFn': {
    emailAction: 'updateSendingAddressName',
    events: ['email.sending_address.renamed'],
  },
  'lib/server/functions/channel-accounts.ts#deleteChannelAccountFn': {
    emailAction: 'removeAddress',
    events: ['email.sending_address.removed'],
  },
  'lib/server/functions/channel-accounts.ts#setEmailSenderFn': {
    emailAction: 'setSenderChoice',
    events: ['email.sender.changed'],
  },
  'lib/server/functions/channel-accounts.ts#restartSendingDomainChecksFn': {
    emailAction: 'restartDomainChecks',
    events: ['email.sending_domain.check_restarted'],
  },
  'lib/server/functions/channel-accounts.ts#deleteSendingDomainFn': {
    emailAction: 'removeDomain',
    events: ['email.sending_domain.removed'],
  },
  'lib/server/functions/channel-accounts.ts#sendTestEmailFn': {
    exempt: 'Sends one test email to the caller; no setting changes.',
  },

  'lib/server/functions/domains.ts#addDomainFn': { events: ['domain.added'] },
  'lib/server/functions/domains.ts#checkDomainOwnershipFn': { events: ['domain.verified'] },
  'lib/server/functions/domains.ts#removeDomainFn': { events: ['domain.removed'] },
  'lib/server/functions/section-domains.ts#setSectionDomainFn': {
    events: ['section_domain.changed'],
  },
  'lib/server/functions/section-domains.ts#verifySectionDomainFn': {
    events: ['section_domain.verified'],
  },

  'lib/server/functions/assistant-connectors.ts#createConnectorFn': {
    events: ['assistant.connector.created'],
  },
  'lib/server/functions/assistant-connectors.ts#updateConnectorFn': {
    events: ['assistant.connector.updated'],
  },
  'lib/server/functions/assistant-connectors.ts#refreshConnectorFn': {
    events: ['assistant.connector.refreshed'],
  },
  'lib/server/functions/assistant-connectors.ts#deleteConnectorFn': {
    events: ['assistant.connector.deleted'],
  },
  'lib/server/functions/assistant-connectors.ts#startConnectorOAuthFn': {
    exempt:
      'Starts a sign-in at the provider; the connector itself is recorded on create and update.',
  },

  'integrations/azure-devops/server/functions.ts#connectAzureDevOpsFn': { connects: true },
  'integrations/freshdesk/server/functions.ts#saveFreshdeskKeyFn': { connects: true },
  'integrations/make/server/functions.ts#saveMakeWebhookFn': { connects: true },
  'integrations/n8n/server/functions.ts#saveN8nWebhookFn': { connects: true },
  'integrations/ntfy/server/functions.ts#saveNtfyFn': { connects: true },
  'integrations/shortcut/server/functions.ts#saveShortcutTokenFn': { connects: true },
  'integrations/stripe/server/functions.ts#saveStripeKeyFn': { connects: true },
  'integrations/zapier/server/functions.ts#saveZapierWebhookFn': { connects: true },
  'integrations/github/server/functions.ts#setGitHubInboxEnabledFn': {
    events: ['integration.updated'],
  },
  'integrations/github/server/functions.ts#setGitHubRepositoryInboxFn': {
    events: ['integration.updated'],
  },
  'integrations/github/server/functions.ts#findGitHubUserFn': { exempt: READ_ONLY },
  'integrations/github/server/functions.ts#suggestGitHubPeopleFn': {
    exempt:
      'Reads accounts from GitHub to suggest matches; nothing is stored until one is accepted.',
  },
  'integrations/github/server/functions.ts#retryGitHubAgentMessageFn': {
    exempt: 'Resends one failed message; no setting changes.',
  },
  'integrations/slack/server/agent/settings.ts#setSlackAssistantEnabledFn': {
    exempt: 'An assistant setting: updateAssistantConfig records it with the actor it is handed.',
  },
  'integrations/zendesk/server/functions.ts#getZendeskConnectUrl': {
    exempt: 'Builds the URL that starts a connect; the connect is recorded when it completes.',
  },
  'integrations/azure-devops/server/functions.ts#fetchAzureDevOpsWorkItemTypesFn': {
    exempt: READ_ONLY,
  },
  'integrations/clickup/server/functions.ts#fetchClickUpListsFn': { exempt: READ_ONLY },
  'integrations/hubspot/server/functions.ts#searchHubSpotContactFn': { exempt: READ_ONLY },
  'integrations/intercom/server/functions.ts#searchIntercomContactFn': { exempt: READ_ONLY },
  'integrations/jira/server/functions.ts#fetchJiraIssueTypesFn': { exempt: READ_ONLY },
  'integrations/trello/server/functions.ts#fetchTrelloListsFn': { exempt: READ_ONLY },
  'integrations/zendesk/server/functions.ts#searchZendeskUserFn': { exempt: READ_ONLY },
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') walk(path, acc)
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      acc.push(path)
    }
  }
  return acc
}

function areaFiles(): string[] {
  const functions = readdirSync(FUNCTIONS_DIR)
    .filter((name) => name.endsWith('.ts') && AREA_FILE.test(name))
    .map((name) => join(FUNCTIONS_DIR, name))
  const integrations = walk(INTEGRATIONS_DIR).filter((path) => path.includes('/server/'))
  return [...functions, ...integrations].filter((path) =>
    readFileSync(path, 'utf8').includes('createServerFn(')
  )
}

interface ScannedFunction {
  key: string
  method: string
  body: string
}

const DECLARATION = /^export const (\w+) = createServerFn\(\{\s*method:\s*'(\w+)'\s*\}\)/

/**
 * The server functions a file declares. A handler's body runs from its
 * declaration to the next top-level statement, so a literal in a neighbouring
 * function never counts for this one.
 */
export function scanServerFunctions(relPath: string, text: string): ScannedFunction[] {
  const lines = text.split('\n')
  const found: ScannedFunction[] = []
  lines.forEach((line, index) => {
    const match = DECLARATION.exec(line)
    if (!match) return
    const body: string[] = [line]
    for (const next of lines.slice(index + 1)) {
      if (/^[A-Za-z/]/.test(next)) break
      body.push(next)
    }
    found.push({ key: `${relPath}#${match[1]}`, method: match[2], body: body.join('\n') })
  })
  return found
}

/** `createServerFn(` calls in a file, declared in any form. */
function declarationCount(text: string): number {
  return text.split('\n').filter((line) => /createServerFn\(/.test(line) && !/^import /.test(line))
    .length
}

const files = areaFiles().map((path) => ({
  relPath: relative(SRC, path),
  text: readFileSync(path, 'utf8'),
}))
const scanned = files.flatMap((file) => scanServerFunctions(file.relPath, file.text))
const writers = scanned.filter((fn) => fn.method !== 'GET')

describe('audit coverage of admin configuration changes', () => {
  it('finds the server function files of every audited area', () => {
    const names = files.map((file) => file.relPath)
    for (const expected of [
      'lib/server/functions/webhooks.ts',
      'lib/server/functions/integrations.ts',
      'lib/server/functions/platform-credentials.ts',
      'lib/server/functions/auth-provider-credentials.ts',
      'lib/server/functions/api-keys.ts',
      'lib/server/functions/personal-api-keys.ts',
      'lib/server/functions/cli-login.ts',
      'lib/server/functions/channel-accounts.ts',
      'lib/server/functions/domains.ts',
      'lib/server/functions/section-domains.ts',
      'integrations/n8n/server/functions.ts',
    ]) {
      expect(names).toContain(expected)
    }
  })

  // A declaration the scan cannot read would hide a function from every check below.
  it('reads every server function declaration in those files', () => {
    const unread = files
      .map((file) => ({
        file: file.relPath,
        declared: declarationCount(file.text),
        read: scanServerFunctions(file.relPath, file.text).length,
      }))
      .filter(({ declared, read }) => declared !== read)
    expect(unread).toEqual([])
  })

  it('lists every function that is not a read, and nothing that has been removed', () => {
    expect(writers.map((fn) => fn.key).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it.each(writers.map((fn) => [fn.key, fn] as const))('%s', (key, fn) => {
    const expectation = EXPECTED[key]
    expect(expectation, `${key} is not listed in EXPECTED`).toBeDefined()
    if ('exempt' in expectation) {
      expect(expectation.exempt.length).toBeGreaterThan(10)
      return
    }
    if ('personalKey' in expectation) {
      const domain = 'lib/server/domains/api-keys/'
      // Approval alone only updates a pending grant. Both paths must call
      // the same audited issuer with the authenticated actor.
      if (expectation.personalKey === 'approval') {
        expect(fn.body).toContain('@/' + domain + 'cli-login')
        expect(fn.body).toContain('approveCliLogin(getRequest(), auth,')
        const flow = readFileSync(join(SRC, domain + 'cli-login.ts'), 'utf8')
        const exchange = flow.match(/^async function exchange\([^]*?^}/m)?.[0] ?? ''
        expect(exchange).toContain('await approvingActor(grant)')
        expect(exchange).toContain('await issuePersonalKey(auth, grant.options)')
      } else {
        expect(fn.body).toContain('@/' + domain + 'personal-key-issue')
        expect(fn.body).toContain('issuePersonalKey(auth, data)')
      }
      const module = readFileSync(join(SRC, domain + 'personal-key-issue.ts'), 'utf8')
      const issuer = module.match(/^export async function issuePersonalKey\([^]*?^}/m)?.[0] ?? ''
      expect(issuer).toContain('await recordAdminChange(auth,')
      expect(issuer).toContain("event: 'api_key.created'")
      expect(issuer).toContain("target: { type: 'api_key', id: result.apiKey.id }")
      expect(issuer).toContain('after: apiKeyAuditView(result.apiKey)')
      return
    }
    if ('connects' in expectation) {
      expect(fn.body).toContain('saveIntegration(')
      return
    }
    expect(fn.body).toMatch(/record(AdminChange|AuditEvent)\(/)
    // Credential changes are shared by the dashboard and REST. Check
    // both the delegation with the actor and that specific action's audit.
    let audited = fn.body
    const action = expectation.loginAction ?? expectation.emailAction
    if (action) {
      const modulePath = expectation.loginAction
        ? 'lib/server/domains/settings/login-credentials'
        : 'lib/server/domains/channel-accounts/management'
      expect(fn.body).toContain(action + '(')
      expect(fn.body).toContain('@/' + modulePath)
      const shared = readFileSync(join(SRC, modulePath + '.ts'), 'utf8')
      const start = shared.indexOf('export async function ' + action + '(')
      expect(start).toBeGreaterThanOrEqual(0)
      const end = shared.indexOf('export async function ', start + 1)
      audited = shared.slice(start, end === -1 ? undefined : end)
      expect(audited).toContain('await audit(')
    }
    for (const event of expectation.events) {
      expect(audited).toContain(`event: '${event}'`)
    }
  })

  it('records a connect in the save path every connect function ends in', () => {
    const save = readFileSync(join(SRC, 'lib/server/integrations/save.ts'), 'utf8')
    expect(save).toContain("event: 'integration.connected'")
  })

  it('cuts a handler body at the next top-level statement', () => {
    const [first, second] = scanServerFunctions(
      'x.ts',
      [
        "export const aFn = createServerFn({ method: 'POST' })",
        '  .handler(async () => {',
        '    return 1',
        '  })',
        '',
        '/** Next. */',
        "export const bFn = createServerFn({ method: 'GET' }).handler(async () => {",
        "  await recordAdminChange(auth, { event: 'webhook.created' })",
        '})',
      ].join('\n')
    )
    expect(first.body).not.toContain('recordAdminChange')
    expect(second).toMatchObject({ key: 'x.ts#bFn', method: 'GET' })
  })
})
