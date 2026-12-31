import type { IssueTrackerCapability, RemotePresentation, TrackerSearch } from './types'

/** The exact-key branch uses the same scope checks as a pasted link. */
export function trackerSearch(
  provider: IssueTrackerCapability,
  isKey: RegExp,
  byTitle: TrackerSearch
): TrackerSearch {
  return async (params) => {
    const { query, config, accessToken } = params
    if (!config.channelId || !query.trim()) return []
    if (!isKey.test(query)) return (await byTitle(params)).slice(0, 10)
    const ref = await provider.inspect!({ auth: { ...config, accessToken }, reference: query })
    return [
      {
        externalId: ref.externalId,
        displayId: ref.externalDisplayId,
        title: ref.title,
        url: ref.externalUrl ?? undefined,
      },
    ]
  }
}

export function presentationColumns(value?: RemotePresentation) {
  const name = value?.assignee?.name
  const url = value?.assignee?.avatarUrl
  return {
    ...(typeof value?.title === 'string' ? { remoteTitle: value.title.slice(0, 512) } : {}),
    ...(value?.assignee !== undefined
      ? {
          remoteAssigneeName: typeof name === 'string' ? name.slice(0, 200) : null,
          remoteAssigneeAvatarUrl:
            typeof url === 'string' && /^https:\/\//i.test(url) && url.length <= 2048 ? url : null,
        }
      : {}),
  }
}

export function linkColumns(value: RemotePresentation) {
  return {
    ...presentationColumns(value),
    ...(value.state ? { remoteState: value.state.slice(0, 64), remoteStateAt: new Date() } : {}),
  }
}
