import { describe, expect, it } from 'vitest'
import {
  evaluateQuorum,
  quorumRequired,
  type QuorumOutcome,
  type QuorumSource,
  type SourceVerdict,
} from '../status.quorum'

/** `d` Down, `u` Up, `?` Unknown verdict, `-` no row; `!` marks the source unavailable. */
function sources(spec: string): QuorumSource[] {
  return spec.split(' ').map((token, i) => {
    const available = !token.endsWith('!')
    const mark = token.replace('!', '')
    const verdict: SourceVerdict | null =
      mark === 'd' ? 'down' : mark === 'u' ? 'up' : mark === '?' ? 'unknown' : null
    return { sourceId: `s${i + 1}`, verdict, available }
  })
}

describe('quorumRequired', () => {
  it.each([
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
  ])('defaults to a majority: %i assigned need %i', (assigned, required) => {
    expect(quorumRequired(null, assigned)).toBe(required)
  })

  it('keeps a configured X between 1 and the number assigned', () => {
    expect(quorumRequired(1, 3)).toBe(1)
    expect(quorumRequired(3, 3)).toBe(3)
    // Fewer sources assigned than the configured X (a location was removed).
    expect(quorumRequired(3, 2)).toBe(2)
    expect(quorumRequired(0, 3)).toBe(1)
    expect(quorumRequired(-2, 3)).toBe(1)
  })

  it('needs nothing when no source is assigned', () => {
    expect(quorumRequired(null, 0)).toBe(0)
    expect(quorumRequired(2, 0)).toBe(0)
  })
})

describe('evaluateQuorum', () => {
  const table: [string, string, number | null, QuorumOutcome][] = [
    // 1 of 1: exactly a single checker.
    ['1 of 1, Down', 'd', null, 'down'],
    ['1 of 1, Up', 'u', null, 'up'],
    ['1 of 1, no row', '-', null, 'unchanged'],
    ['1 of 1, Unknown', '?', null, 'unchanged'],
    ['1 of 1, Down from an unavailable source confirms nothing', 'd!', null, 'unchanged'],
    ['1 of 1, Up from an unavailable source recovers nothing', 'u!', null, 'unchanged'],

    // 2 of 3 (the majority default).
    ['2 of 3, two Down', 'd d u', null, 'down'],
    ['2 of 3, three Down', 'd d d', null, 'down'],
    ['2 of 3, one Down', 'd u u', null, 'up'],
    ['2 of 3, all Up', 'u u u', null, 'up'],
    ['2 of 3, one Down, one dark: must not flip to Up', 'd u u!', null, 'unchanged'],
    ['2 of 3, one Down, one Down but dark', 'd u d!', null, 'unchanged'],
    ['2 of 3, two Up, one dark', 'u u u!', null, 'up'],
    ['2 of 3, one Up, two dark', 'u u! u!', null, 'unchanged'],
    ['2 of 3, a new location with no row', 'd u -', null, 'unchanged'],
    ['2 of 3, Up with a new location with no row', 'u u -', null, 'up'],
    ['2 of 3, the first verdict is Down, two with no row', 'd - -', null, 'unchanged'],
    ['2 of 3, the first verdict is Up, two with no row', 'u - -', null, 'unchanged'],
    ['2 of 3, two Down, one with no row', 'd d -', null, 'down'],

    // 1 of 3: fastest and noisiest.
    ['1 of 3, one Down', 'd u u', 1, 'down'],
    ['1 of 3, all Up', 'u u u', 1, 'up'],
    ['1 of 3, all Up but one dark', 'u u u!', 1, 'unchanged'],
    ['1 of 3, one Down but dark, two Up', 'u u d!', 1, 'unchanged'],
    ['1 of 3, one with no row', 'u u -', 1, 'unchanged'],

    // 3 of 3: slowest and quietest.
    ['3 of 3, three Down', 'd d d', 3, 'down'],
    ['3 of 3, two Down', 'd d u', 3, 'up'],
    ['3 of 3, two Down, one dark', 'd d u!', 3, 'unchanged'],
    ['3 of 3, one Down', 'd u u', 3, 'up'],
    ['3 of 3, one Down, one dark', 'd u u!', 3, 'up'],
    ['3 of 3, two dark', 'u u! u!', 3, 'up'],
    ['3 of 3, one Down, two dark', 'd u! u!', 3, 'unchanged'],

    // Y < X: a configured quorum larger than the sources assigned.
    ['3 required of 2, two Down', 'd d', 3, 'down'],
    ['3 required of 2, one Down', 'd u', 3, 'up'],
    ['3 required of 2, all Up', 'u u', 3, 'up'],
    ['3 required of 1, Down', 'd', 3, 'down'],

    // 2 of 4 and 3 of 4.
    ['3 of 4, three Down', 'd d d u', null, 'down'],
    ['3 of 4, two Down, one dark', 'd d u u!', null, 'unchanged'],
    ['3 of 4, one Down, one dark', 'd u u u!', null, 'up'],
    ['2 of 4, two Down', 'd d u u', 2, 'down'],
    ['2 of 4, one Down, one dark', 'd u u u!', 2, 'unchanged'],
  ]

  it.each(table)('%s', (_label, spec, downQuorum, outcome) => {
    expect(evaluateQuorum(sources(spec), downQuorum).outcome).toBe(outcome)
  })

  it('changes nothing with no sources assigned', () => {
    expect(evaluateQuorum([], null)).toMatchObject({ outcome: 'unchanged', required: 0, total: 0 })
    expect(evaluateQuorum([], 2)).toMatchObject({ outcome: 'unchanged', required: 0, total: 0 })
  })

  it('names the sources behind the outcome and the quorum used', () => {
    expect(evaluateQuorum(sources('d d u! -'), null)).toEqual({
      outcome: 'unchanged',
      required: 3,
      total: 4,
      downSourceIds: ['s1', 's2'],
      upSourceIds: [],
      uncountedSourceIds: ['s3', 's4'],
    })
    expect(evaluateQuorum(sources('d d u'), null)).toMatchObject({
      outcome: 'down',
      required: 2,
      total: 3,
      downSourceIds: ['s1', 's2'],
      upSourceIds: ['s3'],
      uncountedSourceIds: [],
    })
  })

  it('counts a source listed twice once', () => {
    const twice: QuorumSource[] = [
      { sourceId: 'a', verdict: 'down', available: true },
      { sourceId: 'a', verdict: 'down', available: true },
      { sourceId: 'b', verdict: 'up', available: true },
      { sourceId: 'c', verdict: 'up', available: true },
    ]
    expect(evaluateQuorum(twice, null)).toMatchObject({ outcome: 'up', total: 3 })
  })

  // Every combination of verdict and availability for up to 4 sources and
  // every X: the rules hold as properties, not only for the rows above.
  it('holds its rules for every combination up to 4 sources', () => {
    const marks = ['d', 'u', '?', '-', 'd!', 'u!', '?!', '-!']
    let checked = 0
    for (let total = 1; total <= 4; total++) {
      const combos: string[][] = [[]]
      for (let i = 0; i < total; i++) {
        const next: string[][] = []
        for (const c of combos) for (const m of marks) next.push([...c, m])
        combos.splice(0, combos.length, ...next)
      }
      for (const combo of combos) {
        const input = sources(combo.join(' '))
        for (const x of [null, ...Array.from({ length: total }, (_, i) => i + 1)]) {
          const result = evaluateQuorum(input, x)
          const required = quorumRequired(x, total)
          const down = input.filter((s) => s.available && s.verdict === 'down').length
          const up = input.filter((s) => s.available && s.verdict === 'up').length
          const uncounted = total - down - up
          const expected: QuorumOutcome =
            down >= required ? 'down' : down + uncounted < required ? 'up' : 'unchanged'
          expect(result.outcome).toBe(expected)
          // Up always rests on at least one available Up vote.
          if (result.outcome === 'up') expect(up).toBeGreaterThan(0)
          // Down never rests on an unavailable or silent source.
          if (result.outcome === 'down') expect(down).toBeGreaterThanOrEqual(1)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000)
  })
})

describe('an open breaker', () => {
  const open = (sourceId: string, verdict: SourceVerdict): QuorumSource => ({
    sourceId,
    verdict,
    available: false,
    countsUp: true,
  })

  it("drops the source's Down vote", () => {
    expect(evaluateQuorum([open('s1', 'down')], null).outcome).toBe('unchanged')
    expect(
      evaluateQuorum([open('s1', 'down'), { sourceId: 's2', verdict: 'down', available: true }], 2)
        .outcome
    ).toBe('unchanged')
  })

  it("keeps the source's Up vote, so a recovery is never held", () => {
    const result = evaluateQuorum([open('s1', 'up')], null)
    expect(result.outcome).toBe('up')
    expect(result.upSourceIds).toEqual(['s1'])
    expect(
      evaluateQuorum([open('s1', 'up'), { sourceId: 's2', verdict: 'down', available: true }], 2)
        .outcome
    ).toBe('up')
  })
})
