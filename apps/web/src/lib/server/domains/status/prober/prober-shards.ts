/**
 * The shards a prober runtime holds, and the renew-or-claim pass that keeps
 * them.
 *
 * Every `renewMs` the runtime renews the shards it holds in one call, or
 * claims when it holds fewer than the source has. A pass that took longer
 * than `renewMs` swallowed at least one of those ticks, so another follows
 * at once rather than on the next tick, which may come after the lease has
 * lapsed (`onOverran` runs between the two). A shard is live until
 * `ttlMs - safetyMs` after the moment the renew (or claim) was sent,
 * measured on a monotonic clock: if renewals fail, probing stops `safetyMs`
 * before any other process could claim the shard. A renew that comes back
 * without a shard loses it at once (`onLost`).
 */
import { logger } from '@/lib/server/logger'
import type { ProberBackend } from './prober-backend'
import { withTimeout, type MonotonicClock } from './prober-lag'
import type { LeaseGrant } from './prober-lease'

const log = logger.child({ component: 'status-prober' })

interface HeldShard {
  grant: LeaseGrant
  /** Monotonic ms after which this shard is not probed. */
  liveUntil: number
}

export interface ShardLeasesOptions {
  sourceId: string
  lease: ProberBackend['lease']
  clock: MonotonicClock
  ttlMs: number
  safetyMs: number
  renewMs: number
  /** Whether the runtime is stopping: nothing is claimed or kept then. */
  stopping: () => boolean
  /** A renew came back without this shard. */
  onLost: (shard: number) => void
  /** A claim came back with `claimed` (possibly none); `held` is every shard held now. */
  afterClaim: (claimed: LeaseGrant[], held: LeaseGrant[]) => void
  /** Shards were claimed. */
  onClaimed: () => void
  /**
   * A pass overran `renewMs` and another follows at once: the chance for
   * per-tick work (the stored breaker read) that must not wait for the loop.
   */
  onOverran: () => void
}

export class ShardLeases {
  private readonly held = new Map<number, HeldShard>()
  /** The source's shard count, as of the last claim. */
  shardCount = 0

  constructor(private readonly o: ShardLeasesOptions) {}

  get size(): number {
    return this.held.size
  }

  /** Whether the shard is held and inside its safe window. */
  isLive(shard: number): boolean {
    const held = this.held.get(shard)
    return held !== undefined && this.o.clock.monotonic() < held.liveUntil
  }

  anyLive(): boolean {
    for (const shard of this.held.keys()) if (this.isLive(shard)) return true
    return false
  }

  grants(): LeaseGrant[] {
    return [...this.held.values()].map((h) => h.grant)
  }

  epochOf(shard: number): number | undefined {
    return this.held.get(shard)?.grant.epoch
  }

  /** Forget a shard; false when it was not held. */
  delete(shard: number): boolean {
    return this.held.delete(shard)
  }

  /** Forget every shard and return their grants, to release them. */
  takeAll(): LeaseGrant[] {
    const grants = this.grants()
    this.held.clear()
    return grants
  }

  /** Renew or claim, and go again at once after a pass that overran `renewMs`. */
  async renewOrClaim(): Promise<void> {
    for (;;) {
      const startedAt = this.o.clock.monotonic()
      await this.pass()
      if (this.o.stopping() || this.o.clock.monotonic() - startedAt < this.o.renewMs) return
      this.o.onOverran()
    }
  }

  private async pass(): Promise<void> {
    if (this.o.stopping()) return
    const owned = this.grants()
    if (owned.length > 0) {
      const sentAt = this.o.clock.monotonic()
      try {
        const kept = await this.o.lease.renew(owned)
        if (this.o.stopping()) return
        const keptShards = new Set(kept.map((g) => g.shard))
        for (const grant of owned) {
          if (!keptShards.has(grant.shard)) this.o.onLost(grant.shard)
        }
        for (const grant of kept) {
          const held = this.held.get(grant.shard)
          if (held && held.grant.token === grant.token) held.liveUntil = this.liveUntil(sentAt)
        }
      } catch (err) {
        // Keep probing until the safe window ends; the next renew may succeed.
        log.warn({ err }, 'prober lease renew failed')
      }
    }

    if (this.o.stopping() || (this.held.size > 0 && this.held.size >= this.shardCount)) return
    const sentAt = this.o.clock.monotonic()
    let claimed
    try {
      claimed = await this.o.lease.claim()
    } catch (err) {
      log.warn({ err }, 'prober lease claim failed')
      return
    }
    if (this.o.stopping()) {
      // Claimed while shutting down: hand it straight back.
      if (claimed.grants.length > 0) await this.o.lease.release(claimed.grants).catch(() => {})
      return
    }
    this.shardCount = claimed.shardCount
    for (const grant of claimed.grants) {
      this.held.set(grant.shard, { grant, liveUntil: this.liveUntil(sentAt) })
    }
    if (claimed.grants.length > 0) {
      log.info(
        { sourceId: this.o.sourceId, shards: claimed.grants.map((g) => [g.shard, g.epoch]) },
        'prober claimed shards'
      )
    }
    this.o.afterClaim(claimed.grants, this.grants())
    if (claimed.grants.length > 0) this.o.onClaimed()
  }

  /** Give every lease up, waiting at most `timeoutMs`, for shutdown; returns what was held. */
  async releaseAll(timeoutMs: number): Promise<LeaseGrant[]> {
    const grants = this.takeAll()
    if (grants.length === 0) return grants
    await withTimeout(this.o.lease.release(grants), timeoutMs).catch((err) =>
      log.warn({ err }, 'prober could not release its leases; they lapse on their own')
    )
    return grants
  }

  /**
   * Nothing to check: give every lease up rather than renewing it every
   * 10 s. The next claim waits until there is a monitor (`lease.claim`).
   */
  async releaseIdle(): Promise<void> {
    const grants = this.takeAll()
    if (grants.length === 0) return
    await this.o.lease
      .release(grants)
      .catch((err) => log.warn({ err }, 'prober could not release an idle lease'))
    log.debug({ sourceId: this.o.sourceId }, 'no monitors to check; prober lease released')
  }

  private liveUntil(sentAt: number): number {
    return sentAt + this.o.ttlMs - this.o.safetyMs
  }
}
