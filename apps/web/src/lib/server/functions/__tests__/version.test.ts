import { afterEach, describe, it, expect, vi } from 'vitest'

const flags = vi.hoisted(() => ({
  disableUpdateCheck: false as boolean | undefined,
  pooled: false,
  cloud: false,
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({ handler: <T>(fn: T) => fn }),
}))
vi.mock('@/lib/server/config', () => ({
  config: {
    get disableUpdateCheck() {
      return flags.disableUpdateCheck
    },
    get isPooledTenancy() {
      return flags.pooled
    },
  },
}))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({
  getCloudConfig: async () => ({ enabled: flags.cloud }),
}))

import { getLatestVersion, isNewerVersion } from '../version'

const latest = getLatestVersion as unknown as () => Promise<{
  version: string
  releaseUrl: string
} | null>

describe('getLatestVersion', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    flags.disableUpdateCheck = false
    flags.pooled = false
    flags.cloud = false
  })

  function stubReleases() {
    const fetcher = vi.fn(async (_url: string) =>
      Response.json({ tag_name: 'v9.9.9', html_url: 'https://example.com/releases/v9.9.9' })
    )
    vi.stubGlobal('fetch', fetcher)
    return fetcher
  }

  // Runs before the first successful read, so the answer cannot come from the
  // module's cache.
  it('makes no request and reports nothing when the update check is switched off', async () => {
    flags.disableUpdateCheck = true
    const fetcher = stubReleases()

    expect(await latest()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('makes no request on the pooled Cloud fleet, even when called directly', async () => {
    flags.pooled = true
    const fetcher = stubReleases()

    expect(await latest()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('makes no request on a cloud workspace, even when called directly', async () => {
    flags.cloud = true
    const fetcher = stubReleases()

    expect(await latest()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads the latest release when the switch is unset', async () => {
    flags.disableUpdateCheck = undefined
    const fetcher = stubReleases()

    expect(await latest()).toEqual({
      version: '9.9.9',
      releaseUrl: 'https://example.com/releases/v9.9.9',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/QuackbackIO/quackback/releases/latest'
    )
  })

  it('reports nothing once switched off, even with a release already cached', async () => {
    flags.disableUpdateCheck = true
    const fetcher = stubReleases()

    expect(await latest()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('isNewerVersion', () => {
  it('returns true when latest major is higher', () => {
    expect(isNewerVersion('0.4.5', '1.0.0')).toBe(true)
  })

  it('returns true when latest minor is higher', () => {
    expect(isNewerVersion('0.4.5', '0.5.0')).toBe(true)
  })

  it('returns true when latest patch is higher', () => {
    expect(isNewerVersion('0.4.5', '0.4.6')).toBe(true)
  })

  it('returns false when versions are equal', () => {
    expect(isNewerVersion('0.4.5', '0.4.5')).toBe(false)
  })

  it('returns false when current is newer', () => {
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(false)
  })

  it('returns false when latest minor is lower', () => {
    expect(isNewerVersion('0.5.0', '0.4.9')).toBe(false)
  })
})
