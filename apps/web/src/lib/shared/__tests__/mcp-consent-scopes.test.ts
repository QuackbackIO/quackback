import { describe, expect, it } from 'vitest'
import {
  ACCESS_DOMAINS,
  API_KEY_SCOPES,
  MCP_AS_SCOPES,
  MCP_FIRST_CONNECT_SCOPES,
  domainAccessLevels,
} from '@/lib/shared/api-key-scopes'
import {
  CLIENT_REQUESTED_SCOPE_PARAM,
  clientRequestedFromConsentSearch,
  consentGrantScope,
  consentPreset,
  consentPresetLevels,
  defaultSelectedScopes,
  expandAuthorizeScopes,
  hasCapabilityGrant,
  parseScopeList,
  rewriteMcpAuthorizeRequest,
  shapeMcpAuthorizeParams,
} from '../mcp-consent-scopes'

describe('ACCESS_DOMAINS', () => {
  it('lists every capability domain, including write-only changelog', () => {
    expect(ACCESS_DOMAINS.map((d) => d.label)).toEqual([
      'Feedback',
      'Changelog',
      'Help Center',
      'Conversations',
      'Settings',
    ])
    expect(ACCESS_DOMAINS.find((d) => d.domain === 'changelog')).toEqual(
      expect.objectContaining({
        readScope: null,
        writeScope: 'write:changelog',
        kind: 'write_only',
      })
    )
  })
})

describe('defaultSelectedScopes', () => {
  const full = {
    feedback: 'read_write',
    changelog: 'write',
    article: 'read_write',
    chat: 'read_write',
    settings: 'read_write',
  }

  it('defaults a connect that asked for every capability to full access', () => {
    const selected = defaultSelectedScopes([...API_KEY_SCOPES, 'offline_access'])
    expect(domainAccessLevels(selected)).toEqual(full)
    expect(selected).toContain('offline_access')
  })

  it('defaults a reads-only request to full access too', () => {
    // A client that cached the older reads-only challenge, or reads RFC 9728
    // `scopes_supported`, still gets a connection that can write.
    const selected = defaultSelectedScopes([...MCP_FIRST_CONNECT_SCOPES])
    expect(domainAccessLevels(selected)).toEqual(full)
    expect(selected).not.toContain('offline_access')
  })

  it('defaults a request that names no capability to full access', () => {
    expect(domainAccessLevels(defaultSelectedScopes(['openid']))).toEqual(full)
  })

  it('does not widen a request for only some reads to writes', () => {
    // A client that asks for one area is asking for less on purpose.
    const selected = defaultSelectedScopes(['openid', 'read:feedback'])
    expect(selected.filter((scope) => scope.startsWith('write:'))).toEqual([])
    expect(consentPreset(domainAccessLevels(selected))).toBe('read')
  })

  it('keeps a request for some writes to the reads plus those writes', () => {
    const selected = defaultSelectedScopes([
      ...MCP_FIRST_CONNECT_SCOPES,
      'write:feedback',
      'offline_access',
    ])
    expect(selected).toContain('write:feedback')
    expect(selected).toContain('offline_access')
    expect(selected).not.toContain('write:chat')
    expect(domainAccessLevels(selected)).toEqual({
      feedback: 'read_write',
      changelog: 'off',
      article: 'read',
      chat: 'read',
      settings: 'read',
    })
  })
})

describe('consent presets', () => {
  it('full access is every capability and read only is every read', () => {
    expect(consentPresetLevels('full')).toEqual(domainAccessLevels(API_KEY_SCOPES))
    expect(consentPresetLevels('read')).toEqual(domainAccessLevels(MCP_FIRST_CONNECT_SCOPES))
  })

  it('names the choice a selection amounts to', () => {
    expect(consentPreset(consentPresetLevels('full'))).toBe('full')
    expect(consentPreset(consentPresetLevels('read'))).toBe('read')
    expect(consentPreset({ ...consentPresetLevels('full'), settings: 'read' })).toBe('custom')
    expect(consentPreset({ ...consentPresetLevels('read'), changelog: 'write' })).toBe('custom')
  })
})

describe('consentGrantScope', () => {
  it('always includes identity and orders the grant like the AS catalogue', () => {
    expect(consentGrantScope(['write:feedback', 'read:feedback'])).toBe(
      'openid profile email read:feedback write:feedback'
    )
  })

  it('expands a write-only grant to include the sibling read', () => {
    expect(consentGrantScope(['write:feedback'])).toBe(
      'openid profile email read:feedback write:feedback'
    )
  })
})

describe('expandAuthorizeScopes', () => {
  it('is the full AS allow-list so consent can grant writes the client omitted', () => {
    expect(expandAuthorizeScopes().split(' ')).toEqual([...MCP_AS_SCOPES])
  })
})

describe('shapeMcpAuthorizeParams', () => {
  const CATALOGUE = MCP_AS_SCOPES.join(' ')
  const CHALLENGE = API_KEY_SCOPES.join(' ')

  function shape(input: Record<string, string>) {
    const params = new URLSearchParams(input)
    shapeMcpAuthorizeParams(params)
    return {
      scope: params.get('scope'),
      prompt: params.get('prompt'),
      requested: params.get(CLIENT_REQUESTED_SCOPE_PARAM),
    }
  }

  it('sends a request on with its own scope when no page is certain', () => {
    expect(shape({ scope: 'read:feedback' })).toEqual({
      scope: 'read:feedback',
      prompt: null,
      requested: 'read:feedback',
    })
    expect(shape({ scope: `${CHALLENGE} offline_access` })).toEqual({
      scope: `offline_access ${CHALLENGE}`,
      prompt: null,
      requested: `offline_access ${CHALLENGE}`,
    })
    expect(shape({ scope: CATALOGUE }).prompt).toBeNull()
  })

  it('keeps other prompt values on a request it does not widen', () => {
    expect(shape({ scope: 'read:feedback', prompt: 'login' })).toMatchObject({
      scope: 'read:feedback',
      prompt: 'login',
    })
  })

  it('adds the read a named write brings, and nothing else', () => {
    expect(shape({ scope: 'read:feedback write:article write:changelog' }).scope).toBe(
      'read:feedback write:changelog read:article write:article'
    )
  })

  it('drops scopes the server does not know', () => {
    expect(shape({ scope: 'read:feedback mcp claudeai' })).toMatchObject({
      scope: 'read:feedback',
      requested: 'read:feedback',
    })
  })

  it('offers the catalogue, with the page forced, when the client asks for the page', () => {
    expect(shape({ scope: 'read:feedback', prompt: 'consent' })).toEqual({
      scope: CATALOGUE,
      prompt: 'consent',
      requested: 'read:feedback',
    })
    expect(shape({ scope: 'read:feedback', prompt: 'login consent' }).prompt).toBe('login consent')
  })

  it('forces the page for a plain connect that stops short of every capability', () => {
    const plain = [
      '',
      'openid profile email offline_access',
      'read:feedback read:article read:chat',
    ]
    for (const scope of plain) {
      expect(shape({ scope }), scope).toMatchObject({ scope: CATALOGUE, prompt: 'consent' })
    }
    expect(shape({}), 'no scope param').toEqual({
      scope: CATALOGUE,
      prompt: 'consent',
      requested: '',
    })
    expect(shape({ scope: 'mcp' }), 'only unknown scopes').toMatchObject({
      scope: CATALOGUE,
      prompt: 'consent',
      requested: '',
    })
    expect(shape({ scope: '', prompt: 'login' }).prompt).toBe('login consent')
  })

  it('never widens a silent request', () => {
    expect(shape({ scope: 'read:feedback', prompt: 'none' })).toEqual({
      scope: 'read:feedback',
      prompt: 'none',
      requested: 'read:feedback',
    })
    expect(shape({ scope: 'read:feedback read:article read:chat', prompt: 'none' }).scope).toBe(
      'read:feedback read:article read:chat'
    )
    // Better Auth refuses `none` beside another value; it is not rewritten into one that passes.
    expect(shape({ scope: 'read:feedback', prompt: 'none consent' })).toMatchObject({
      scope: 'read:feedback',
      prompt: 'none consent',
    })
  })

  it('gives a silent request that names no capability the reads', () => {
    const reads = `openid profile email ${MCP_FIRST_CONNECT_SCOPES.join(' ')}`
    expect(shape({ prompt: 'none' }).scope).toBe(reads)
    expect(shape({ scope: 'mcp', prompt: 'none' }).scope).toBe(reads)
    expect(shape({ scope: 'openid offline_access', prompt: 'none' }).scope).toBe(
      `openid profile email offline_access ${MCP_FIRST_CONNECT_SCOPES.join(' ')}`
    )
  })

  it('never leaves a request without a scope', () => {
    for (const prompt of [undefined, 'none', 'login', 'consent']) {
      for (const scope of [undefined, '', ' ', 'mcp']) {
        const input: Record<string, string> = {}
        if (prompt !== undefined) input.prompt = prompt
        if (scope !== undefined) input.scope = scope
        expect(shape(input).scope, JSON.stringify(input)).toBeTruthy()
      }
    }
  })

  it('offers the catalogue only with the page forced, unless the client asked for it all', () => {
    const scopes = ['', 'read:feedback', 'write:chat', CHALLENGE, 'openid', 'offline_access mcp']
    for (const prompt of [undefined, 'none', 'login', 'consent']) {
      for (const scope of scopes) {
        const input: Record<string, string> = { scope }
        if (prompt !== undefined) input.prompt = prompt
        const out = shape(input)
        if (out.scope === CATALOGUE) expect(out.prompt, JSON.stringify(input)).toContain('consent')
      }
    }
  })

  it('takes the first of a repeated scope or prompt and writes each once', () => {
    const params = new URLSearchParams('scope=read:feedback&prompt=none')
    params.append('scope', CATALOGUE)
    params.append('prompt', 'consent')
    shapeMcpAuthorizeParams(params)
    expect(params.getAll('scope')).toEqual(['read:feedback'])
    expect(params.getAll('prompt')).toEqual(['none'])
  })

  it('ignores a qb_requested_scope the client sent', () => {
    for (const scope of ['read:feedback', CATALOGUE]) {
      const params = new URLSearchParams({ scope, qb_requested_scope: 'write:chat' })
      params.append(CLIENT_REQUESTED_SCOPE_PARAM, 'write:feedback')
      shapeMcpAuthorizeParams(params)
      expect(params.getAll(CLIENT_REQUESTED_SCOPE_PARAM)).toEqual([scope])
    }
  })
})

describe('rewriteMcpAuthorizeRequest', () => {
  const AUTHORIZE = 'http://localhost:3008/api/auth/oauth2/authorize'

  it('shapes the query of a GET', async () => {
    const request = await rewriteMcpAuthorizeRequest(
      new Request(`${AUTHORIZE}?client_id=c&scope=read:feedback+read:article+read:chat`)
    )
    const url = new URL(request.url)
    expect(url.searchParams.get('client_id')).toBe('c')
    expect(url.searchParams.get('scope')?.split(' ')).toEqual([...MCP_AS_SCOPES])
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(parseScopeList(url.searchParams.get(CLIENT_REQUESTED_SCOPE_PARAM))).toEqual([
      'read:feedback',
      'read:article',
      'read:chat',
    ])
  })

  it('shapes the form body of a POST, which is where its parameters are read from', async () => {
    const request = await rewriteMcpAuthorizeRequest(
      new Request(`${AUTHORIZE}?scope=write:chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: 'client_id=c&prompt=none',
      })
    )
    expect(request.method).toBe('POST')
    const body = new URLSearchParams(await request.text())
    expect(body.get('client_id')).toBe('c')
    expect(body.get('prompt')).toBe('none')
    expect(body.get('scope')).toBe(`openid profile email ${MCP_FIRST_CONNECT_SCOPES.join(' ')}`)
  })

  it('hands on an empty form for a POST in any other encoding', async () => {
    for (const init of [
      { headers: { 'content-type': 'application/json' }, body: '{"client_id":"c"}' },
      { headers: { 'content-type': 'text/plain' }, body: 'client_id=c' },
      {},
    ]) {
      const request = await rewriteMcpAuthorizeRequest(
        new Request(`${AUTHORIZE}?client_id=c`, { method: 'POST', ...init })
      )
      expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded')
      expect(await request.text()).toBe('')
    }
  })

  it('leaves every other request alone', async () => {
    for (const path of [
      '/api/auth/oauth2/token',
      '/api/auth/oauth2/consent',
      '/api/auth/get-session',
    ]) {
      const request = new Request(`http://localhost:3008${path}?scope=read:feedback`)
      expect(await rewriteMcpAuthorizeRequest(request)).toBe(request)
    }
  })
})

describe('clientRequestedFromConsentSearch', () => {
  it('prefers the preserved client request over the expanded authorize scope', () => {
    expect(
      clientRequestedFromConsentSearch({
        requested: 'read:feedback read:article read:chat',
        scope: expandAuthorizeScopes(),
      })
    ).toEqual(['read:feedback', 'read:article', 'read:chat'])
  })

  it('does not treat an expanded scope= as the client request', () => {
    expect(clientRequestedFromConsentSearch({ scope: expandAuthorizeScopes() })).toEqual([
      ...MCP_FIRST_CONNECT_SCOPES,
    ])
  })
})

describe('hasCapabilityGrant', () => {
  it('requires at least one API-key scope', () => {
    expect(hasCapabilityGrant(['offline_access'])).toBe(false)
    expect(hasCapabilityGrant(['read:feedback'])).toBe(true)
    expect(hasCapabilityGrant(API_KEY_SCOPES)).toBe(true)
  })
})
