import type { RemoteItemMatch } from '@/lib/server/integrations/types'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { SyncRequestError } from '@/lib/server/integrations/sync/errors'

interface SearchResult {
  repository_url?: unknown
  number?: unknown
  title?: unknown
  pull_request?: unknown
}

/**
 * A GitHub token can see repositories outside the one linked to the workspace.
 * Send a title phrase to the configured destination only. Check membership
 * again on the response and build the link from the validated issue number.
 * https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests
 */
export async function searchGitHubIssues({
  accessToken,
  config,
  query,
}: {
  accessToken: string
  config: Record<string, unknown>
  query: string
}): Promise<RemoteItemMatch[]> {
  const repo = config.channelId
  if (
    typeof repo !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repo) ||
    /\/\.{1,2}$/.test(repo)
  ) {
    throw new SyncRequestError(
      'SYNC_DESTINATION_CHANGED',
      'Choose a GitHub repository for this connection.'
    )
  }
  const phrase = query
    .replace(/["\\\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!phrase) return []
  if (phrase.length > 250)
    throw new SyncRequestError(
      'SYNC_REMOTE_CHECK_FAILED',
      'Use at most 250 characters to search issue titles.'
    )
  const url = new URL('https://api.github.com/search/issues')
  url.searchParams.set('q', `repo:${repo} is:issue in:title "${phrase}"`)
  url.searchParams.set('per_page', '20')
  const response = await integrationFetch(url, {
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'quackback',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(new Error('GitHub issue search failed.'), { status: response.status })
  }
  const result = (await response.json()) as { items?: SearchResult[]; incomplete_results?: boolean }
  if (!Array.isArray(result?.items) || result.incomplete_results === true)
    throw new Error('GitHub issue search did not complete.')
  const expected = 'https://api.github.com/repos/' + repo.toLowerCase()
  const matches: RemoteItemMatch[] = []
  for (const item of result.items.slice(0, 20)) {
    if (
      item?.pull_request ||
      typeof item?.repository_url !== 'string' ||
      item.repository_url.toLowerCase() !== expected
    )
      continue
    const { number, title } = item
    if (
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number <= 0 ||
      typeof title !== 'string' ||
      !title.trim()
    )
      continue
    matches.push({
      externalId: String(number),
      displayId: `${repo}#${number}`,
      title,
      url: `https://github.com/${repo}/issues/${number}`,
    })
  }
  return matches
}
