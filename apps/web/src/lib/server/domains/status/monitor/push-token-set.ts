/**
 * The hashes of every push monitor's token (heartbeat pings and inbound
 * alerts), per workspace, in this process: a token whose hash is not here is
 * refused without a read, so guessed tokens cost no lookups however many
 * addresses send them.
 *
 * - A workspace's set is read whole (`load`, one query: a workspace has few
 *   monitors) when first asked about and again once it is `ttlMs` old, so
 *   tokens changed by another process are picked up.
 * - A hash not in the set reads the set again, at most once per
 *   `missReloadMs` per workspace; asks that arrive meanwhile share the read
 *   in flight. A token issued by another process is taken within that time;
 *   reads stay bounded by that rate whatever is sent.
 * - A token issued by this process is `add`ed once its write commits, and
 *   kept across a read that started before it.
 * - A hash in the set is not proof: the caller still reads the monitor by
 *   token, so a token removed elsewhere is refused at once.
 * - At most `maxWorkspaces` sets are kept; the least recently asked about
 *   goes first.
 */

interface WorkspaceTokens {
  hashes: Set<string>
  /** Hashes added by this process, by the add sequence they were given. */
  added: Map<string, number>
  /** When the set was last read; null before the first read finished. */
  loadedAt: number | null
  /** When the last read started. */
  reloadAt: number
  inFlight: Promise<void> | null
}

export interface PushTokenSetLimits {
  ttlMs: number
  missReloadMs: number
  maxWorkspaces: number
}

export class PushTokenSet {
  private readonly workspaces = new Map<string, WorkspaceTokens>()
  private addSeq = 0

  constructor(
    /** Every push token hash of the current workspace. */
    private readonly load: () => Promise<Iterable<string>>,
    private readonly limits: PushTokenSetLimits = {
      ttlMs: 60_000,
      missReloadMs: 5_000,
      maxWorkspaces: 1_000,
    }
  ) {}

  /** Whether `hash` names a push monitor of `workspace`, as far as this process knows. */
  async has(workspace: string, hash: string, now: number): Promise<boolean> {
    const tokens = this.entry(workspace)
    const stale = tokens.loadedAt === null || now - tokens.loadedAt >= this.limits.ttlMs
    if (!stale && tokens.hashes.has(hash)) return true
    if (tokens.inFlight) {
      await tokens.inFlight
    } else if (tokens.loadedAt === null || now - tokens.reloadAt >= this.limits.missReloadMs) {
      await this.reload(tokens, now)
    }
    return tokens.hashes.has(hash)
  }

  /** A token this process issued, once its write has committed. */
  add(workspace: string, hash: string): void {
    const tokens = this.workspaces.get(workspace)
    if (!tokens) return
    tokens.hashes.add(hash)
    tokens.added.set(hash, ++this.addSeq)
  }

  clear(): void {
    this.workspaces.clear()
  }

  private entry(workspace: string): WorkspaceTokens {
    let tokens = this.workspaces.get(workspace)
    if (tokens) {
      this.workspaces.delete(workspace)
    } else {
      tokens = {
        hashes: new Set(),
        added: new Map(),
        loadedAt: null,
        reloadAt: Number.NEGATIVE_INFINITY,
        inFlight: null,
      }
    }
    this.workspaces.set(workspace, tokens)
    for (const [oldest] of this.workspaces) {
      if (this.workspaces.size <= this.limits.maxWorkspaces) break
      this.workspaces.delete(oldest)
    }
    return tokens
  }

  private reload(tokens: WorkspaceTokens, now: number): Promise<void> {
    tokens.reloadAt = now
    const startSeq = this.addSeq
    const read = (async () => {
      const hashes = new Set(await this.load())
      for (const [hash, seq] of tokens.added) {
        // Added after this read started: the read may not have seen it.
        if (seq > startSeq) hashes.add(hash)
        else tokens.added.delete(hash)
      }
      tokens.hashes = hashes
      tokens.loadedAt = now
    })()
    tokens.inFlight = read.finally(() => {
      tokens.inFlight = null
    })
    return tokens.inFlight
  }
}
