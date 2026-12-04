/**
 * The hashes of every push monitor's token (heartbeat pings and inbound
 * alerts), per workspace, in this process: a token whose hash is not here is
 * refused without a read, so guessed tokens cost no lookups however many
 * addresses send them.
 *
 * - A workspace's set is read whole (`load`, one query: a workspace has few
 *   monitors) when first asked about and again once it is `ttlMs` old, so
 *   tokens changed by another process are picked up.
 * - A read starts at most once per `missReloadMs` per workspace, whether the
 *   last one succeeded or not, and the workspace's asks share the read in
 *   flight; so reads stay bounded by that rate whatever is sent, also for a
 *   workspace whose set was dropped or never read.
 * - The answer (`TokenAnswer`) is `unknown` only when a read that started for
 *   this ask lacks the hash. A hash missing from a set read before the ask
 *   arrived is `unsure`, and the caller answers "try again shortly", so a
 *   token issued by another process is never told it does not exist.
 * - A read that fails keeps the set it had (`onReadFailed` is told), so a
 *   hash in it is still `known`.
 * - A token issued by this process is `add`ed once its write commits, and
 *   kept across a read that started before it.
 * - `known` is not proof: the caller still reads the monitor by token, so a
 *   token removed elsewhere is refused at once.
 * - At most `maxWorkspaces` sets are kept, and only a `known` answer makes a
 *   set the most recent or pushes the least recently known one out. A miss
 *   never moves or pushes out a kept set: a new non-empty set read for a miss
 *   is kept as the oldest while there is room, and an empty one is not kept,
 *   so guessed tokens cannot push out the sets valid tokens are checked
 *   against. When each workspace's last read started is kept for ten times
 *   as many, so a dropped set is not read again sooner.
 */

export type TokenAnswer = 'known' | 'unknown' | 'unsure'

interface WorkspaceTokens {
  hashes: Set<string>
  /** Hashes added by this process, by the add sequence they were given. */
  added: Map<string, number>
  /** When the set was last read successfully; null before the first. */
  loadedAt: number | null
  inFlight: Promise<void> | null
}

function newTokens(): WorkspaceTokens {
  return { hashes: new Set(), added: new Map(), loadedAt: null, inFlight: null }
}

export interface PushTokenSetLimits {
  ttlMs: number
  missReloadMs: number
  maxWorkspaces: number
}

export class PushTokenSet {
  /** Kept sets, oldest first. */
  private readonly workspaces = new Map<string, WorkspaceTokens>()
  /** Sets not kept yet, held while an ask about them is answered so later asks share its read. */
  private readonly pending = new Map<string, WorkspaceTokens>()
  /** When each workspace's last read started, kept past its set. */
  private readonly attempts = new Map<string, number>()
  private addSeq = 0

  constructor(
    /** Every push token hash of the current workspace. */
    private readonly load: () => Promise<Iterable<string>>,
    private readonly onReadFailed: (err: unknown) => void = () => {},
    private readonly limits: PushTokenSetLimits = {
      ttlMs: 60_000,
      missReloadMs: 5_000,
      maxWorkspaces: 5_000,
    }
  ) {}

  /** Whether `hash` names a push monitor of `workspace`, as far as this process can tell now. */
  async has(workspace: string, hash: string, now: number): Promise<TokenAnswer> {
    const tokens = this.entry(workspace)
    const answer = await this.answer(workspace, tokens, hash, now)
    this.settle(workspace, tokens, answer)
    return answer
  }

  /** A token this process issued, once its write has committed. */
  add(workspace: string, hash: string): void {
    let tokens = this.workspaces.get(workspace)
    if (!tokens) {
      // Kept at once, also when pending, so a miss answered next cannot drop it.
      tokens = this.pending.get(workspace) ?? newTokens()
      this.keepAsRecent(workspace, tokens)
    }
    tokens.hashes.add(hash)
    tokens.added.set(hash, ++this.addSeq)
  }

  clear(): void {
    this.workspaces.clear()
    this.pending.clear()
    this.attempts.clear()
  }

  /** The workspace's set, kept or pending, or a new pending one; nothing moves. */
  private entry(workspace: string): WorkspaceTokens {
    let tokens = this.workspaces.get(workspace) ?? this.pending.get(workspace)
    if (!tokens) {
      tokens = newTokens()
      this.pending.set(workspace, tokens)
    }
    return tokens
  }

  private async answer(
    workspace: string,
    tokens: WorkspaceTokens,
    hash: string,
    now: number
  ): Promise<TokenAnswer> {
    const fresh = tokens.loadedAt !== null && now - tokens.loadedAt < this.limits.ttlMs
    if (fresh && tokens.hashes.has(hash)) return 'known'
    if (tokens.inFlight) {
      // Started before this ask arrived: its set may predate the token.
      await tokens.inFlight
    } else if (
      now - (this.attempts.get(workspace) ?? Number.NEGATIVE_INFINITY) >=
      this.limits.missReloadMs
    ) {
      if (await this.read(workspace, tokens, now)) {
        return tokens.hashes.has(hash) ? 'known' : 'unknown'
      }
    }
    return tokens.hashes.has(hash) ? 'known' : 'unsure'
  }

  /**
   * Place the set once an ask is answered. Only a known token makes a set
   * the most recent or pushes another out; a miss leaves a kept set where it
   * is, keeps a new non-empty one as the oldest while there is room, and
   * forgets an empty one.
   */
  private settle(workspace: string, tokens: WorkspaceTokens, answer: TokenAnswer): void {
    if (this.pending.get(workspace) === tokens && !tokens.inFlight) {
      this.pending.delete(workspace)
    }
    if (answer === 'known') {
      this.keepAsRecent(workspace, tokens)
      return
    }
    const kept = this.workspaces.get(workspace) === tokens
    if (tokens.hashes.size === 0) {
      if (kept && !tokens.inFlight) this.workspaces.delete(workspace)
      return
    }
    if (kept || this.workspaces.has(workspace)) return
    if (this.workspaces.size >= this.limits.maxWorkspaces) return
    const rest = [...this.workspaces]
    this.workspaces.clear()
    this.workspaces.set(workspace, tokens)
    for (const [w, t] of rest) this.workspaces.set(w, t)
  }

  private keepAsRecent(workspace: string, tokens: WorkspaceTokens): void {
    this.workspaces.delete(workspace)
    this.workspaces.set(workspace, tokens)
    for (const [oldest] of this.workspaces) {
      if (this.workspaces.size <= this.limits.maxWorkspaces) break
      this.workspaces.delete(oldest)
    }
  }

  /** Read the set again; false when the read failed and the old set stays. */
  private async read(workspace: string, tokens: WorkspaceTokens, now: number): Promise<boolean> {
    this.attempts.delete(workspace)
    this.attempts.set(workspace, now)
    for (const [oldest] of this.attempts) {
      if (this.attempts.size <= this.limits.maxWorkspaces * 10) break
      this.attempts.delete(oldest)
    }
    const startSeq = this.addSeq
    let ok = false
    // Deferred, so `inFlight` is set before the read can finish and clear it.
    const read = Promise.resolve().then(async () => {
      try {
        const hashes = new Set(await this.load())
        for (const [hash, seq] of tokens.added) {
          // Added after this read started: the read may not have seen it.
          if (seq > startSeq) hashes.add(hash)
          else tokens.added.delete(hash)
        }
        tokens.hashes = hashes
        tokens.loadedAt = now
        ok = true
      } catch (err) {
        this.onReadFailed(err)
      } finally {
        tokens.inFlight = null
      }
    })
    tokens.inFlight = read
    await read
    return ok
  }
}
