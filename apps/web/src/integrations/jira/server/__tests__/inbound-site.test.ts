import { createHmac } from 'crypto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const SECRET = 'jira-client-secret'

const logSpies = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/lib/server/logger', () => {
  const child = () => ({ ...logSpies, child })
  return { logger: { ...logSpies, child }, createLogger: () => ({ ...logSpies, child }) }
})

vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  getPlatformCredentials: vi.fn(async () => ({ clientSecret: SECRET })),
}))

vi.mock('@/integrations/jira/server/issues', () => ({
  getJiraIssueStatus: vi.fn(),
}))

import { jiraInboundHandler } from '../inbound'
import { jwtClaimNames, observeJiraDeliverySite } from '../inbound-site'

const CLOUD_ID = '11111111-2222-3333-4444-555555555555'
const OTHER_CLOUD_ID = '99999999-8888-7777-6666-555555555555'
const config = { cloudId: CLOUD_ID, siteUrl: 'https://acme.atlassian.net' }

function bearerJwt(claims: Record<string, unknown> = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({ iss: 'jira', exp: Math.floor(Date.now() / 1000) + 3600, ...claims })
  ).toString('base64url')
  const data = `${header}.${payload}`
  return `${data}.${createHmac('sha256', SECRET).update(data).digest('base64url')}`
}

function delivery(self: string | undefined) {
  return JSON.stringify({
    webhookEvent: 'jira:issue_updated',
    issue: { id: '10042', key: 'PROJ-12', ...(self ? { self } : {}) },
    changelog: { items: [{ field: 'status', fromString: 'To Do', toString: 'Done' }] },
  })
}

const onSite = (host: string) => `https://${host}/rest/api/2/issue/10042`
const onGateway = (cloudId: string) =>
  `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/10042`

beforeEach(() => {
  vi.clearAllMocks()
})

describe('observeJiraDeliverySite', () => {
  it('matches a self link on the connected site host', () => {
    expect(observeJiraDeliverySite(delivery(onSite('acme.atlassian.net')), config)).toEqual({
      check: 'match',
      evidence: ['host'],
    })
  })

  it('matches the host whatever its case', () => {
    expect(observeJiraDeliverySite(delivery(onSite('ACME.atlassian.net')), config).check).toBe(
      'match'
    )
  })

  it('matches a gateway self link carrying the connected site id', () => {
    expect(observeJiraDeliverySite(delivery(onGateway(CLOUD_ID)), config)).toEqual({
      check: 'match',
      evidence: ['cloud_id'],
    })
  })

  it('reports a self link on another site host', () => {
    expect(observeJiraDeliverySite(delivery(onSite('other.atlassian.net')), config)).toEqual({
      check: 'mismatch',
      evidence: ['host'],
      deliveredSite: 'other.atlassian.net',
    })
  })

  it('reports a gateway self link carrying another site id', () => {
    expect(observeJiraDeliverySite(delivery(onGateway(OTHER_CLOUD_ID)), config)).toEqual({
      check: 'mismatch',
      evidence: ['cloud_id'],
      deliveredSite: OTHER_CLOUD_ID,
    })
  })

  it('reports a mismatch when any one self link names another site', () => {
    const body = JSON.stringify({
      issue: { self: onSite('acme.atlassian.net') },
      user: { self: 'https://other.atlassian.net/rest/api/2/user?accountId=abc' },
    })
    expect(observeJiraDeliverySite(body, config).check).toBe('mismatch')
  })

  it.each([
    ['is the placeholder stored when the site lookup failed', 'unknown'],
    ['is empty', ''],
    ['is absent', undefined],
  ])('skips when the stored site id %s', (_label, cloudId) => {
    const observed = observeJiraDeliverySite(delivery(onSite('other.atlassian.net')), {
      ...config,
      cloudId,
    })
    expect(observed).toEqual({ check: 'skipped', evidence: ['host'] })
  })

  it('has no evidence when the delivery carries no self link', () => {
    expect(observeJiraDeliverySite(delivery(undefined), config)).toEqual({
      check: 'no_evidence',
      evidence: [],
    })
  })

  it('has no evidence when only a host is named and no site URL is stored', () => {
    const observed = observeJiraDeliverySite(delivery(onSite('other.atlassian.net')), {
      cloudId: CLOUD_ID,
      siteUrl: '',
    })
    expect(observed).toEqual({ check: 'no_evidence', evidence: ['host'] })
  })

  it.each([['not json'], ['null'], ['[]'], ['{"issue":{"self":"not a url"}}'], ['']])(
    'has no evidence for the body %j',
    (body) => {
      expect(observeJiraDeliverySite(body, config).check).toBe('no_evidence')
    }
  )
})

describe('jwtClaimNames', () => {
  it('lists the claim names in order, without their values', () => {
    expect(jwtClaimNames(bearerJwt({ sub: 'account-1', context: { site: 'x' } }))).toEqual([
      'context',
      'exp',
      'iss',
      'sub',
    ])
  })

  it.each([[''], ['a.b'], ['a.!!!.c'], [`a.${Buffer.from('[1]').toString('base64url')}.c`]])(
    'returns nothing for the token %j',
    (token) => {
      expect(jwtClaimNames(token)).toEqual([])
    }
  )
})

describe('jiraInboundHandler.verifySignature site logging', () => {
  function verify(body: string, cfg: Record<string, unknown> | undefined, token = bearerJwt()) {
    const request = new Request('https://app.example.com/hook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    return jiraInboundHandler.verifySignature(request, body, '', cfg ? { config: cfg } : undefined)
  }

  it('accepts a delivery from the connected site without a warning', async () => {
    expect(await verify(delivery(onSite('acme.atlassian.net')), config)).toBe(true)
    expect(logSpies.warn).not.toHaveBeenCalled()
    expect(logSpies.info).toHaveBeenCalledWith(
      { claim_names: ['exp', 'iss'], site_check: 'match', site_evidence: ['host'] },
      expect.any(String)
    )
  })

  it('warns about a delivery from another site and still accepts it', async () => {
    expect(await verify(delivery(onSite('other.atlassian.net')), config)).toBe(true)
    expect(logSpies.warn).toHaveBeenCalledTimes(1)
    expect(logSpies.warn).toHaveBeenCalledWith(
      {
        claim_names: ['exp', 'iss'],
        site_check: 'mismatch',
        site_evidence: ['host'],
        delivered_site: 'other.atlassian.net',
        connected_site: CLOUD_ID,
      },
      expect.any(String)
    )
  })

  it('does not warn when the stored site id is the lookup placeholder', async () => {
    const cfg = { ...config, cloudId: 'unknown' }
    expect(await verify(delivery(onSite('other.atlassian.net')), cfg)).toBe(true)
    expect(logSpies.warn).not.toHaveBeenCalled()
    expect(logSpies.info).toHaveBeenCalledWith(
      expect.objectContaining({ site_check: 'skipped' }),
      expect.any(String)
    )
  })

  it('accepts a delivery when no connection config is passed', async () => {
    expect(await verify(delivery(onSite('other.atlassian.net')), undefined)).toBe(true)
    expect(logSpies.warn).not.toHaveBeenCalled()
  })

  it('logs claim names and never claim values, the token or the body', async () => {
    const token = bearerJwt({ sub: 'account-secret-value' })
    await verify(delivery(onSite('acme.atlassian.net')), config, token)
    const logged = JSON.stringify([...logSpies.info.mock.calls, ...logSpies.warn.mock.calls])
    expect(logged).toContain('"sub"')
    expect(logged).not.toContain('account-secret-value')
    expect(logged).not.toContain(token)
    expect(logged).not.toContain('PROJ-12')
  })

  it('logs nothing about the site for a token that fails verification', async () => {
    const result = await verify(delivery(onSite('other.atlassian.net')), config, 'a.b.c')
    expect((result as Response).status).toBe(401)
    expect(logSpies.warn).not.toHaveBeenCalled()
    expect(logSpies.info).not.toHaveBeenCalled()
  })
})
