import { describe, expect, it, vi, afterEach } from 'vitest'
import { getIntegration } from '../index'
import { trackerOption } from '../manual-links'
import { trackerNoun, linkedNoun, trackerLabel } from '@/lib/shared/tracker-words'

afterEach(() => vi.restoreAllMocks())
const auth = { accessToken: 'test' }
const response = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 })
describe('linked tracker items', () => {
  it('uses the common noun only when all providers agree', () => {
    expect(linkedNoun(['linear', 'github'])).toBe('issue')
    expect(linkedNoun(['azure_devops'])).toBe('workItem')
    expect(linkedNoun(['github', 'azure_devops'])).toBe('item')
    expect(trackerNoun('trello')).toBe('card')
    expect(trackerNoun('notion')).toBe('page')
    expect(trackerLabel('azure_devops')).toEqual({ noun: 'tag', past: 'tagged' })
    expect(trackerLabel('github')).toEqual({ noun: 'label', past: 'labelled' })
  })
  it('only offers manual trackers and keeps international project names usable', () => {
    const option = (integrationType: string, channelId: string) =>
      trackerOption({
        id: 'integration_test',
        connectedAt: null,
        integrationType,
        config: { channelId },
      } as Parameters<typeof trackerOption>[0])
    expect(option('notion', 'database')).toBeNull()
    expect(option('azure_devops', '東京:Bug')?.destination).toBe('東京:Bug')
    expect(option('github', 'https://example.org/secret')?.destination).toBeNull()
  })
  it('searches only the configured GitHub repository and rejects pull requests', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      response({
        items: [
          { number: 1, html_url: 'https://github.com/qb/web/issues/1', title: 'Blue' },
          {
            number: 2,
            html_url: 'https://github.com/qb/web/issues/2',
            title: 'Blue',
            pull_request: {},
          },
          { number: 3, html_url: 'https://github.com/qb/api/issues/3', title: 'Blue' },
        ],
      })
    )
    const rows = await getIntegration('github')!.externalLinks!.search!({
      ...auth,
      config: { channelId: 'qb/web' },
      query: 'Blue',
    })
    expect(rows.map((x) => x.externalId)).toEqual(['1'])
    expect(new URL(String(spy.mock.calls[0][0])).searchParams.get('q')).toContain('repo:qb/web')
  })
  it('resolves Linear links to the webhook UUID and refuses another team', async () => {
    const issue = {
      id: 'opaque',
      identifier: 'APP-5',
      url: 'https://linear.app/abc/issue/APP-5',
      title: 'Example',
      team: { id: 'team' },
      assignee: { name: 'Lee', avatarUrl: 'https://example.org/avatar' },
      state: { name: 'Done' },
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response({ data: { issue } }))
    const inspect = getIntegration('linear')!.issues!.inspect!
    expect(
      await inspect({ auth: { ...auth, channelId: 'team' }, reference: issue.url + '/example' })
    ).toMatchObject({ externalId: 'opaque', assignee: { name: 'Lee' }, state: 'Done' })
    await expect(
      inspect({ auth: { ...auth, channelId: 'other' }, reference: 'APP-5' })
    ).rejects.toThrow()
  })
  it('checks the actual Jira project on lookup and rejects foreign results', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      response({
        key: 'QB-9',
        fields: { project: { id: '3' }, summary: 'Fix', status: { name: 'Open' } },
      })
    )
    const inspect = getIntegration('jira')!.issues!.inspect!
    const ctx = {
      ...auth,
      channelId: '3:10',
      cloudId: 'cloud',
      siteUrl: 'https://qb.atlassian.net',
    }
    expect(await inspect({ auth: ctx, reference: 'qb-9' })).toMatchObject({
      title: 'Fix',
      externalId: 'QB-9',
    })
    await expect(
      inspect({ auth: { ...ctx, channelId: '2:10' }, reference: 'QB-9' })
    ).rejects.toThrow()
  })
  it('checks the Azure project even for a bare work item key', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      response({ id: 5, fields: { 'System.TeamProject': 'Web', 'System.Title': 'Fix' } })
    )
    const inspect = getIntegration('azure_devops')!.issues!.inspect!
    const ctx = { ...auth, organizationName: 'qb', channelId: 'Web:Bug' }
    expect(await inspect({ auth: ctx, reference: 'AB#5' })).toMatchObject({
      title: 'Fix',
      externalId: '5',
    })
    await expect(
      inspect({ auth: { ...ctx, channelId: 'API:Bug' }, reference: '5' })
    ).rejects.toThrow()
  })
})

describe('destination-scoped title search', () => {
  it('keeps Linear team and title in typed filters and caps results at ten', async () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({
      id: String(i),
      team: { id: i === 0 ? 'wrong' : 'team' },
      title: 'Login',
      identifier: 'WEB-' + i,
    }))
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response({ data: { issues: { nodes } } }))
    const rows = await getIntegration('linear')!.externalLinks!.search!({
      ...auth,
      config: { channelId: 'team' },
      query: 'Login',
    })
    expect(rows).toHaveLength(10)
    expect(rows[0].externalId).toBe('1')
    const { variables } = JSON.parse(String(spy.mock.calls[0][1]?.body))
    expect(variables.filter).toEqual({
      team: { id: { eq: 'team' } },
      title: { containsIgnoreCase: 'Login' },
    })
  })
  it('requests only the configured Jira project and keeps title input out of JQL operators', async () => {
    const issues = ['1', '2'].map((id) => ({
      key: 'APP-' + id,
      fields: { project: { id }, summary: 'Login' },
    }))
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ issues }))
    const rows = await getIntegration('jira')!.externalLinks!.search!({
      ...auth,
      config: { channelId: '2:Bug', cloudId: 'cloud' },
      query: 'Login" OR project=OTHER',
    })
    expect(rows.map((row) => row.externalId)).toEqual(['APP-2'])
    const { jql, maxResults } = JSON.parse(String(spy.mock.calls[0][1]?.body))
    expect(jql).toContain('project = "2"')
    expect(jql).not.toContain('project=OTHER')
    expect(maxResults).toBe(10)
  })
  it('rejects Azure results that moved to a different project or were not requested', async () => {
    const value = [1, 2, 3].map((id) => ({
      id,
      fields: { 'System.TeamProject': id === 1 ? 'other' : '東京', 'System.Title': 'Login' },
    }))
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({ workItems: [{ id: 1 }, { id: 2 }] }))
      .mockResolvedValueOnce(response({ value }))
    const rows = await getIntegration('azure_devops')!.externalLinks!.search!({
      ...auth,
      config: { channelId: '東京:Bug', organizationName: 'qb' },
      query: 'Login',
    })
    expect(rows.map((row) => row.displayId)).toEqual(['AB#2'])
    expect(String(spy.mock.calls[0][0])).toContain(
      '/qb/' + encodeURIComponent('東京') + '/_apis/wit/wiql'
    )
    expect(String(spy.mock.calls[1][0])).toContain('ids=1,2')
  })
})
