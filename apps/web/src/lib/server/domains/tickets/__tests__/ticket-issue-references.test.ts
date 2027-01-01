import { describe, expect, it } from 'vitest'
import { githubIssues } from '@/integrations/github/server/issues'
import { jiraIssues } from '@/integrations/jira/server/issues'
import { azureDevOpsIssues } from '@/integrations/azure-devops/server/issues'

describe('githubIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    githubIssues.parseRef!(input, config)

  it('parses a full issue URL into the stored link fields', () => {
    expect(parse('https://github.com/acme/widgets/issues/142')).toEqual({
      externalId: '142',
      externalDisplayId: 'acme/widgets#142',
      externalUrl: 'https://github.com/acme/widgets/issues/142',
    })
  })

  it('tolerates www, http, trailing slash, query, and hash', () => {
    for (const input of [
      'http://github.com/acme/widgets/issues/7',
      'https://www.github.com/acme/widgets/issues/7/',
      'https://github.com/acme/widgets/issues/7?foo=bar',
      'https://github.com/acme/widgets/issues/7#issuecomment-1',
    ]) {
      expect(parse(input)?.externalId).toBe('7')
      expect(parse(input)?.externalDisplayId).toBe('acme/widgets#7')
    }
  })

  it('parses the owner/repo#number shorthand (dots/dashes tolerated, trimmed)', () => {
    expect(parse('  acme/widgets#9  ')?.externalUrl).toBe(
      'https://github.com/acme/widgets/issues/9'
    )
    expect(parse('my-org/my.repo-2#3')?.externalDisplayId).toBe('my-org/my.repo-2#3')
  })

  it('rejects everything else', () => {
    for (const input of [
      '',
      'not a ref',
      '#123',
      '123',
      'acme/widgets',
      'acme/widgets#',
      'acme/widgets#abc',
      'https://github.com/acme/widgets/pull/142',
      'https://gitlab.com/acme/widgets/issues/142',
      'https://github.com/acme/issues/142',
    ]) {
      expect(parse(input)).toBeNull()
    }
  })

  it('accepts any configured repository and names it, refusing the rest', () => {
    const repos = [
      { id: 'dest_widgets', externalId: 'acme/widgets' },
      { id: 'dest_gadgets', externalId: 'acme/gadgets' },
    ]
    expect(githubIssues.parseRef!('ACME/Gadgets#4', { channelId: 'acme/widgets' }, repos)).toEqual({
      externalId: '4',
      externalDisplayId: 'ACME/Gadgets#4',
      externalUrl: 'https://github.com/ACME/Gadgets/issues/4',
      destinationId: 'dest_gadgets',
    })
    expect(() => githubIssues.parseRef!('other/repo#1', {}, repos)).toThrowError(
      /connected repository \(acme\/widgets, acme\/gadgets\)/
    )
  })

  it('throws REPO_MISMATCH when the integration pins a different repository', () => {
    expect(() =>
      parse('https://github.com/other/repo/issues/1', { channelId: 'acme/widgets' })
    ).toThrowError(/connected repository/)
    // Same repo (case-insensitive) passes.
    expect(parse('ACME/Widgets#1', { channelId: 'acme/widgets' })?.externalId).toBe('1')
  })
})

describe('jiraIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    jiraIssues.parseRef!(input, config)

  it('parses a browse URL, keeping the pasted URL and uppercasing the key', () => {
    expect(parse('https://acme.atlassian.net/browse/proj-42')).toEqual({
      externalId: 'PROJ-42',
      externalDisplayId: 'PROJ-42',
      externalUrl: 'https://acme.atlassian.net/browse/proj-42',
    })
  })

  it('parses the bare KEY-123 shorthand, deriving a URL from config.siteUrl when present', () => {
    expect(parse('PROJ-42')).toEqual({
      externalId: 'PROJ-42',
      externalDisplayId: 'PROJ-42',
      externalUrl: null,
    })
    expect(parse('proj-42', { siteUrl: 'https://acme.atlassian.net/' })?.externalUrl).toBe(
      'https://acme.atlassian.net/browse/PROJ-42'
    )
  })

  it('rejects non-refs', () => {
    for (const input of ['', 'PROJ', 'PROJ-', '42', 'https://acme.atlassian.net/browse/']) {
      expect(parse(input)).toBeNull()
    }
  })

  it('pins the connected site when configured (bare-key collision guard)', () => {
    expect(() =>
      parse('https://evil.atlassian.net/browse/PROJ-1', { siteUrl: 'https://acme.atlassian.net' })
    ).toThrowError(/connected jira site/i)
    expect(
      parse('https://acme.atlassian.net/browse/PROJ-1', {
        siteUrl: 'https://acme.atlassian.net',
      })?.externalId
    ).toBe('PROJ-1')
  })
})

describe('azureDevOpsIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    azureDevOpsIssues.parseRef!(input, config)

  it('parses a work item URL (URL-only by design), dev.azure.com and legacy hosts', () => {
    expect(parse('https://dev.azure.com/acme/widgets/_workitems/edit/123')).toEqual({
      externalId: '123',
      externalDisplayId: '#123',
      externalUrl: 'https://dev.azure.com/acme/widgets/_workitems/edit/123',
    })
    expect(parse('https://acme.visualstudio.com/widgets/_workitems/edit/9')?.externalId).toBe('9')
  })

  it('rejects bare numbers, foreign hosts, and non-workitem URLs', () => {
    for (const input of [
      '123',
      '#123',
      'https://dev.azure.com/acme/widgets/_boards/board/1',
      'https://example.com/acme/widgets/_workitems/edit/123',
    ]) {
      expect(parse(input)).toBeNull()
    }
  })

  it('pins the connected organization when configured', () => {
    expect(() =>
      parse('https://dev.azure.com/evil/widgets/_workitems/edit/1', { organizationName: 'acme' })
    ).toThrowError(/connected organization/i)
    expect(
      parse('https://dev.azure.com/ACME/widgets/_workitems/edit/1', { organizationName: 'acme' })
        ?.externalId
    ).toBe('1')
  })
})
