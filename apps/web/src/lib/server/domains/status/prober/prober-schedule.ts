/**
 * When each monitor is checked, and which shard owns a workspace.
 *
 * Every monitor starts at a stable offset inside its interval, hashed from the
 * source and the monitor, so a restart keeps each monitor's slot, monitors
 * spread across the interval instead of firing together, and two locations
 * check one monitor at different moments.
 */

/** FNV-1a, 32 bits. Stable across processes and releases; not for security. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** The monitor's slot inside its interval, in milliseconds from the interval's start. */
export function checkOffsetMs(sourceId: string, componentId: string, intervalMs: number): number {
  return stableHash(`${sourceId}:${componentId}`) % intervalMs
}

/** The first slot strictly after `nowMs`: a time `t` with `(t - offset) mod interval = 0`. */
export function nextRunAt(nowMs: number, intervalMs: number, offsetMs: number): number {
  const into = (((nowMs - offsetMs) % intervalMs) + intervalMs) % intervalMs
  return nowMs - into + intervalMs
}

/** The shard that owns a workspace's monitors for a source with `shardCount` shards. */
export function shardForWorkspace(workspaceKey: string, shardCount: number): number {
  if (shardCount <= 1) return 0
  return stableHash(workspaceKey) % shardCount
}
