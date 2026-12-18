import { createServerFn } from '@tanstack/react-start'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'version' })

// --- Semver comparison (exported for testing) ---

export function isNewerVersion(current: string, latest: string): boolean {
  const [cMajor, cMinor, cPatch] = current.split('.').map(Number)
  const [lMajor, lMinor, lPatch] = latest.split('.').map(Number)
  if (lMajor !== cMajor) return lMajor > cMajor
  if (lMinor !== cMinor) return lMinor > cMinor
  return lPatch > cPatch
}

// --- In-memory cache ---

interface VersionCache {
  data: LatestVersionResult
  expiresAt: number
}

const CACHE_TTL_MS = 60 * 60 * 1000 // 1 hour
const FETCH_TIMEOUT_MS = 1500
const FAILURE_RETRY_MS = 5 * 60 * 1000 // 5 minutes

let versionCache: VersionCache | null = null
let lastFailureAt: number | null = null

// --- Types ---

export interface LatestVersionResult {
  version: string
  releaseUrl: string
}

// --- Server function ---

/**
 * The latest published release, for the admin app's update notice. One plain
 * GET to the public releases API, cached for an hour; it sends nothing about
 * this install. `DISABLE_UPDATE_CHECK=true` switches it off: no request is
 * made and no notice is shown. Cloud never asks (see update-check.ts), even
 * when this function is called directly rather than from the admin layout.
 */
export const getLatestVersion = createServerFn({ method: 'GET' }).handler(
  async (): Promise<LatestVersionResult | null> => {
    if (config.isPooledTenancy || config.disableUpdateCheck) return null
    // Imported here, not at the top: the admin route imports this module for
    // isNewerVersion, and a top-level import would ship the settings service
    // in the browser bundle.
    const { getCloudConfig } = await import('@/lib/server/domains/settings/cloud/cloud.service')
    if ((await getCloudConfig()).enabled) return null

    // Return cached result if fresh
    if (versionCache && Date.now() < versionCache.expiresAt) {
      return versionCache.data
    }

    // If we recently failed to reach GitHub, don't retry yet — serve
    // whatever we have (stale success value, or null) instead of hanging
    // on a dead network for every render.
    if (lastFailureAt && Date.now() - lastFailureAt < FAILURE_RETRY_MS) {
      return versionCache?.data ?? null
    }

    try {
      const res = await fetch(
        'https://api.github.com/repos/QuackbackIO/quackback/releases/latest',
        {
          headers: { Accept: 'application/vnd.github.v3+json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }
      )

      if (!res.ok) {
        log.warn({ status: res.status }, 'github api returned non-ok status')
        lastFailureAt = Date.now()
        return versionCache?.data ?? null
      }

      const release = (await res.json()) as { tag_name: string; html_url: string }
      const version = release.tag_name.replace(/^v/, '')

      const data: LatestVersionResult = {
        version,
        releaseUrl: release.html_url,
      }

      versionCache = { data, expiresAt: Date.now() + CACHE_TTL_MS }
      lastFailureAt = null
      return data
    } catch (err) {
      log.warn({ err }, 'failed to fetch latest release')
      lastFailureAt = Date.now()
      return versionCache?.data ?? null
    }
  }
)
