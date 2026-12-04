/**
 * The per-workspace set of push token hashes: reads bounded by the reload
 * rate, single-flight reloads, tokens added by this process kept across a
 * read already in flight, the TTL, and the workspace cap.
 */
import { describe, expect, it } from 'vitest'
import { PushTokenSet } from '../push-token-set'

/** A store of hashes per workspace, read the way the real loader reads its own. */
function store(initial: Record<string, string[]>) {
  const tokens = new Map(Object.entries(initial).map(([w, h]) => [w, new Set(h)]))
  let current = ''
  const reads: string[] = []
  let gate: Promise<void> | null = null
  return {
    tokens,
    reads,
    /** Hold reads until the returned function is called. */
    hold(): () => void {
      let release = () => {}
      gate = new Promise((r) => (release = r))
      return () => {
        gate = null
        release()
      }
    },
    as(workspace: string) {
      current = workspace
    },
    load: async () => {
      const workspace = current
      reads.push(workspace)
      if (gate) await gate
      return [...(tokens.get(workspace) ?? [])]
    },
  }
}

const limits = { ttlMs: 60_000, missReloadMs: 5_000, maxWorkspaces: 2 }

describe('PushTokenSet', () => {
  it('reads a workspace once, then answers from memory', async () => {
    const s = store({ w: ['a', 'b'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    expect(await set.has('w', 'a', 0)).toBe(true)
    expect(await set.has('w', 'b', 1_000)).toBe(true)
    expect(s.reads).toEqual(['w'])
  })

  it('reads again on a miss at most once per interval, whatever is sent', async () => {
    const s = store({ w: ['a'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    await set.has('w', 'a', 0)
    for (let i = 0; i < 1_000; i++) expect(await set.has('w', `guess${i}`, 1_000 + i)).toBe(false)
    expect(s.reads).toHaveLength(1)
    expect(await set.has('w', 'guess', 5_000)).toBe(false)
    expect(s.reads).toHaveLength(2)
  })

  it('misses that arrive together share one read', async () => {
    const s = store({ w: ['a'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    const release = s.hold()
    const asks = Array.from({ length: 200 }, (_, i) => set.has('w', `guess${i}`, 0))
    release()
    expect(await Promise.all(asks)).toEqual(Array(200).fill(false))
    expect(s.reads).toHaveLength(1)
  })

  it('takes a token issued elsewhere on the next read after a miss', async () => {
    const s = store({ w: ['a'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    await set.has('w', 'a', 0)
    s.tokens.get('w')!.add('new')
    expect(await set.has('w', 'new', 1_000)).toBe(false)
    expect(await set.has('w', 'new', 5_000)).toBe(true)
  })

  it('drops a token removed elsewhere once the set is TTL old', async () => {
    const s = store({ w: ['a'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    await set.has('w', 'a', 0)
    s.tokens.get('w')!.delete('a')
    expect(await set.has('w', 'a', 59_999)).toBe(true)
    expect(await set.has('w', 'a', 60_000)).toBe(false)
  })

  it('keeps a token this process added across a read that started before it', async () => {
    const s = store({ w: ['a'] })
    const set = new PushTokenSet(s.load, limits)
    s.as('w')
    await set.has('w', 'a', 0)
    const release = s.hold()
    const reading = set.has('w', 'guess', 5_000)
    // Committed after the read began, so the read does not see it.
    set.add('w', 'mine')
    release()
    await reading
    expect(await set.has('w', 'mine', 6_000)).toBe(true)
  })

  it('keeps at most the cap of workspaces, dropping the least recently asked about', async () => {
    const s = store({ w1: ['a'], w2: ['b'], w3: ['c'] })
    const set = new PushTokenSet(s.load, limits)
    for (const w of ['w1', 'w2', 'w1', 'w3']) {
      s.as(w)
      await set.has(w, 'x', 0)
    }
    expect(s.reads).toEqual(['w1', 'w2', 'w3'])
    s.as('w1')
    expect(await set.has('w1', 'a', 0)).toBe(true)
    s.as('w2')
    expect(await set.has('w2', 'b', 0)).toBe(true)
    // w1 was kept; w2 was dropped for w3 and is read again.
    expect(s.reads).toEqual(['w1', 'w2', 'w3', 'w2'])
  })
})
