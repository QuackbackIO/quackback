import { describe, it, expect, vi, beforeEach } from 'vitest'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { searchGitHubIssues } from '../issue-search'

vi.mock('@/lib/server/integrations/sync/transport', () => ({ integrationFetch: vi.fn() }))
const remote = vi.mocked(integrationFetch)
const search = (query: string, channelId = 'Org/Test.Repo') =>
  searchGitHubIssues({ accessToken: 'synthetic-token', config: { channelId }, query })
const issue = {
  title: 'Correct issue',
  number: 381,
  repository_url: 'https://api.github.com/repos/org/test.repo',
}

describe('GitHub title search', () => {
  beforeEach(() => remote.mockReset())
  it('sends a single title phrase and returns reusable references only from the configured repository', async () => {
    remote.mockResolvedValueOnce(
      Response.json({
        items: [
          { ...issue, body: 'private', html_url: 'https://example.invalid/untrusted' },
          { ...issue, pull_request: {} },
          { ...issue, repository_url: 'https://api.github.com/repos/another/test.repo' },
          { ...issue, repository_url: issue.repository_url + '/issues' },
          { ...issue, number: 0 },
          { ...issue, number: 2.5 },
          { ...issue, number: '42' },
          null,
          {},
        ],
      })
    )
    const rows = await search('Import "best" \\ data\nrepo:other/name')
    expect(rows).toEqual([
      {
        externalId: '381',
        displayId: 'Org/Test.Repo#381',
        url: 'https://github.com/Org/Test.Repo/issues/381',
        title: 'Correct issue',
      },
    ])
    const [target, init] = remote.mock.calls[0]!
    const url = new URL(String(target))
    expect(url.origin + url.pathname).toBe('https://api.github.com/search/issues')
    expect(url.searchParams.get('q')).toBe(
      'repo:Org/Test.Repo is:issue in:title "Import best data repo:other/name"'
    )
    expect(url.searchParams.get('per_page')).toBe('20')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer synthetic-token')
  })
  it('refuses an unset or malformed repository and never searches all repositories', async () => {
    for (const value of [
      '',
      'team',
      'org/../other',
      'org/..',
      'org/repo repo:other/name',
      'https://github.com/org/repo',
    ]) {
      await expect(search('test', value)).rejects.toMatchObject({
        code: 'SYNC_DESTINATION_CHANGED',
      })
    }
    expect(await search('"  "')).toEqual([])
    expect(remote).not.toHaveBeenCalled()
  })
  it('identifies an authentication refusal without exposing the provider response', async () => {
    remote.mockResolvedValueOnce(new Response('internal text', { status: 401 }))
    await expect(search('test')).rejects.toMatchObject({
      status: 401,
      message: 'GitHub issue search failed.',
    })
    expect(remote).toHaveBeenCalledTimes(1)
  })
  it('never reports a partial or malformed reply as an empty search', async () => {
    for (const value of [{}, { items: [issue], incomplete_results: true }]) {
      remote.mockResolvedValueOnce(Response.json(value))
      await expect(search('Example')).rejects.toThrow('did not complete')
    }
  })
})
