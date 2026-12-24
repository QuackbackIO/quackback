import { config } from '@/lib/server/config'

/**
 * Whether this deployment checks for new releases at all: self-hosted only.
 * The Quackback Cloud fleet (pooled tenancy, whatever a workspace's billing
 * record says) and any cloud workspace are upgraded for their owners, so they
 * are never told a release is out. `DISABLE_UPDATE_CHECK=true` switches it off
 * on a self-hosted install.
 */
export function updateCheckAllowedHere(cloudEnabled: boolean): boolean {
  return !config.isPooledTenancy && !cloudEnabled && !config.disableUpdateCheck
}
