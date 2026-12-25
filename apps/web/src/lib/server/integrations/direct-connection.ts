/** Check a provider before storing credentials. Shared by browser and API.
 * Verification never writes workspace state. Webhook and ntfy providers
 * receive the same test message as a connection from the dashboard.
 */
import { providerFetch } from './provider-fetch'
import { safeFetch } from '@/lib/server/content/ssrf-guard'
import { parseNtfyUrl } from '@/integrations/ntfy/server/url'
import { organizationFromUrl } from '@/integrations/azure-devops/server/url'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'

function check(response: Response, message: string, hint = '') {
  if (!response.ok)
    throw withRefusalValues(
      new ValidationError('CONNECTION_TEST_FAILED', message + ' HTTP ' + response.status + hint),
      { status: response.status }
    )
}

export async function verifyWebhook(
  provider: 'make' | 'n8n' | 'zapier',
  { webhookUrl }: { webhookUrl: string }
) {
  const { hostname } = new URL(webhookUrl)
  if (
    provider === 'make' &&
    !hostname.endsWith('.make.com') &&
    !hostname.endsWith('.integromat.com')
  )
    throw withRefusalValues(
      new ValidationError('INVALID_WEBHOOK_URL', 'Webhook URL must be a Make (make.com) URL'),
      { host: 'make.com' }
    )
  if (provider === 'zapier' && hostname !== 'hooks.zapier.com')
    throw withRefusalValues(
      new ValidationError('INVALID_WEBHOOK_URL', 'Webhook URL must be a hooks.zapier.com URL'),
      { host: 'hooks.zapier.com' }
    )
  const response = await safeFetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'test',
      timestamp: new Date().toISOString(),
      message: 'Quackback webhook test',
    }),
  })
  check(response, 'Webhook test failed:')
  const workspaceName = { make: 'Make', n8n: 'n8n', zapier: 'Zapier' }[provider]
  return { accessToken: webhookUrl, config: { webhookUrl, channelId: webhookUrl, workspaceName } }
}

export async function verifyNtfy(data: { url: string; token?: string }) {
  const parsed = parseNtfyUrl(data.url)
  if (!parsed)
    throw new ValidationError(
      'INVALID_NTFY_URL',
      'Enter a valid ntfy topic URL, e.g. https://ntfy.sh/my-topic (topics may only contain letters, numbers, - and _)'
    )
  const { origin, topic } = parsed
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (data.token) headers.Authorization = `Bearer ${data.token}`
  const response = await safeFetch(`${origin}/`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      topic,
      title: 'Quackback connected',
      message: 'ntfy notifications are now set up.',
      tags: ['white_check_mark'],
    }),
  })
  check(
    response,
    'ntfy test failed:',
    [401, 403].includes(response.status) ? ' (check the access token / topic permissions)' : ''
  )
  return { accessToken: data.token ?? '', config: { channelId: data.url, workspaceName: 'ntfy' } }
}

const fixedEndpoint = { redirect: 'error' as const }
export async function verifyShortcut(data: { apiToken: string }) {
  const response = await providerFetch('https://api.app.shortcut.com/api/v3/member', {
    ...fixedEndpoint,
    signal: AbortSignal.timeout(15000),
    headers: { 'Shortcut-Token': data.apiToken, 'Content-Type': 'application/json' },
  })
  if (response.status === 401)
    throw new ValidationError(
      'INVALID_API_TOKEN',
      'Invalid API token. Please check your Shortcut API token and try again.'
    )
  check(response, 'Failed to validate Shortcut token:')
  const member = (await response.json()) as { workspace2?: { name: string; url_slug: string } }
  return {
    accessToken: data.apiToken,
    config: {
      workspaceName: member.workspace2?.name || 'Shortcut',
      workspaceSlug: member.workspace2?.url_slug || '',
    },
  }
}
export async function verifyAzureDevOps(data: { organizationUrl: string; pat: string }) {
  const organizationName = organizationFromUrl(data.organizationUrl)
  if (!organizationName)
    throw new ValidationError(
      'INVALID_ORGANIZATION_URL',
      'Invalid Azure DevOps URL. Use https://dev.azure.com/your-organization or https://your-organization.visualstudio.com'
    )
  const { listProjects } = await import('@/integrations/azure-devops/server/api')
  await listProjects(data.pat, organizationName)
  return {
    accessToken: data.pat,
    config: { organizationName, organizationUrl: data.organizationUrl },
  }
}
export async function verifyStripe(data: { apiKey: string }) {
  const response = await providerFetch('https://api.stripe.com/v1/balance', {
    ...fixedEndpoint,
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${data.apiKey}` },
  })
  check(response, 'Invalid Stripe API key:')
  return { accessToken: data.apiKey, config: { workspaceName: 'Stripe' } }
}
export async function verifyFreshdesk(data: { subdomain: string; apiKey: string }) {
  const response = await safeFetch(
    `https://${data.subdomain}.freshdesk.com/api/v2/settings/helpdesk`,
    {
      timeoutMs: 15000,
      onOverflow: 'error',
      headers: { Authorization: 'Basic ' + btoa(data.apiKey + ':X') },
    }
  )
  check(response, 'Invalid Freshdesk credentials:')
  const info = (await response.json()) as { name?: string }
  return {
    accessToken: data.apiKey,
    config: {
      subdomain: data.subdomain,
      workspaceName: info.name || data.subdomain + '.freshdesk.com',
    },
  }
}
