/**
 * The quorum evaluator: a monitor's state over the verdicts of the sources
 * that check it. Pure, so every combination is testable without a database;
 * `recordSourceVerdict` runs it under the monitor's row lock.
 *
 * With X sources required and the assigned sources each Down, Up or silent:
 *
 * - **Down** when at least X available sources say Down.
 * - **Up** only when the Down votes plus the sources that are not counted are
 *   fewer than X, so the monitor recovers only when even the missing sources
 *   could not keep it Down. A location dropping out mid-outage never flips a
 *   monitor to Up.
 * - **Otherwise unchanged.** With 1 of 1 this is exactly a single checker.
 *
 * A source is counted when it is available and has a verdict. An unavailable
 * source, and one with no verdict yet (no row: a new location or a new
 * monitor), is neither a Down vote nor an Up vote: it can block a recovery
 * but never confirm a Down. Up therefore always rests on at least one
 * counted Up vote.
 *
 * A source whose breaker is open is unavailable for its Down votes only: its
 * Up vote still counts (`countsUp`), since a target it reached is up. So an
 * open breaker holds new Downs but never holds a recovery.
 */
import type { StatusSourceVerdict } from '@/lib/server/db'

export type SourceVerdict = StatusSourceVerdict

/** One assigned source as the evaluator sees it. */
export interface QuorumSource {
  sourceId: string
  /** The source's verdict; null when it has no row for this monitor yet. */
  verdict: SourceVerdict | null
  /** Whether the source can be trusted now (see `SourceAvailability`). */
  available: boolean
  /** Whether its Up vote counts even when it is not available. Default `available`. */
  countsUp?: boolean
}

export type QuorumOutcome = 'down' | 'up' | 'unchanged'

export interface QuorumResult {
  outcome: QuorumOutcome
  /** X: Down votes needed. */
  required: number
  /** Y: sources assigned. */
  total: number
  /** Available sources saying Down, in input order. */
  downSourceIds: string[]
  /** Sources whose Up vote counts, saying Up, in input order. */
  upSourceIds: string[]
  /** Sources that are unavailable or have no verdict yet, in input order. */
  uncountedSourceIds: string[]
}

/**
 * X for a monitor: the configured `down_quorum` kept between 1 and the number
 * of sources assigned, or a majority of them when none is set (1 of 1, 2 of 2,
 * 2 of 3, 3 of 4). Zero when no source is assigned.
 */
export function quorumRequired(downQuorum: number | null, assigned: number): number {
  if (assigned <= 0) return 0
  if (downQuorum === null) return Math.floor(assigned / 2) + 1
  return Math.min(assigned, Math.max(1, Math.trunc(downQuorum)))
}

export function evaluateQuorum(
  sources: readonly QuorumSource[],
  downQuorum: number | null
): QuorumResult {
  const seen = new Set<string>()
  const downSourceIds: string[] = []
  const upSourceIds: string[] = []
  const uncountedSourceIds: string[] = []
  for (const source of sources) {
    if (seen.has(source.sourceId)) continue
    seen.add(source.sourceId)
    if (source.available && source.verdict === 'down') downSourceIds.push(source.sourceId)
    else if ((source.countsUp ?? source.available) && source.verdict === 'up')
      upSourceIds.push(source.sourceId)
    else uncountedSourceIds.push(source.sourceId)
  }

  const total = seen.size
  const required = quorumRequired(downQuorum, total)
  const down = downSourceIds.length
  let outcome: QuorumOutcome = 'unchanged'
  if (total > 0 && down >= required) outcome = 'down'
  else if (total > 0 && down + uncountedSourceIds.length < required) outcome = 'up'

  return { outcome, required, total, downSourceIds, upSourceIds, uncountedSourceIds }
}
