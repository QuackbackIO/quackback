/**
 * The per-workspace set of push token hashes: reads bounded by the reload
 * rate (also for a set never read or one whose reads fail), shared reads,
 * `unknown` only from a read started for the ask, a failed read keeping the
 * old set, tokens added by this process kept across a read already in
 * flight, the TTL, and the workspace cap.
 */
import { describe, expect, it } from 'vitest'
import { PushTokenSet } from '../push-token-set'

/** A store of hashes per workspace, read the way the real loader reads its own. */
function store(initial: Record<string, string[]>) {
  const tokens = new Map(Object.entries(initial).map(([w, h]) => [w, new Set(h)]))
  let current = ''
  let failing = false
  const reads: string[] = []
  let gate: Promise<void> | null = null
  return {
    tokens,
    reads,
    fail(on: boolean) {
      failing = on
    },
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
      if (failing) throw new Error('connection refused')
      return [...(tokens.get(workspace) ?? [])]
    },
  }
}

const limits = { ttlMs: 60_000, missReloadMs: 5_000, maxWorkspaces: 2 }

function setOf(s: ReturnType<typeof store>, failures: unknown[] = []) {
  return new PushTokenSet(s.load, (err) => failures.push(err), limits)
}

describe('PushTokenSet', () => {
  it('reads a workspace once, then answers from memory', async () => {
    const s = store({ w: ['a', 'b'] })
    const set = setOf(s)
    s.as('w')
    expect(await set.has('w', 'a', 0)).toBe('known')
    expect(await set.has('w', 'b', 1_000)).toBe('known')
    expect(s.reads).toEqual(['w'])
  })

  it('reads again on a miss at most once per interval, whatever is sent', async () => {
    const s = store({ w: ['a'] })
    const set = setOf(s)
    s.as('w')
    await set.has('w', 'a', 0)
    for (let i = 0; i < 1_000; i++) await set.has('w', `guess${i}`, 1_000 + i)
    expect(s.reads).toHaveLength(1)
    expect(await set.has('w', 'guess', 5_000)).toBe('unknown')
    expect(s.reads).toHaveLength(2)
  })

  it('answers unknown only when a read started for the ask lacks the hash', async () => {
    const s = store({ w: ['a'] })
    const set = setOf(s)
    s.as('w')
    expect(await set.has('w', 'guess', 0)).toBe('unknown')
    // Issued by another process after that read: not denied, only deferred.
    s.tokens.get('w')!.add('new')
    expect(await set.has('w', 'new', 1_000)).toBe('unsure')
    expect(await set.has('w', 'guess', 1_000)).toBe('unsure')
    expect(await set.has('w', 'new', 5_000)).toBe('known')
  })

  it('asks that join a read already in flight share it, and a hash it lacks is unsure', async () => {
    const s = store({ w: ['a'] })
    const set = setOf(s)
    s.as('w')
    const release = s.hold()
    const first = set.has('w', 'guess0', 0)
    const joined = Array.from({ length: 199 }, (_, i) => set.has('w', `guess${i + 1}`, 0))
    const real = set.has('w', 'a', 0)
    release()
    expect(await first).toBe('unknown')
    expect(new Set(await Promise.all(joined))).toEqual(new Set(['unsure']))
    expect(await real).toBe('known')
    expect(s.reads).toHaveLength(1)
  })

  it('a set never read, whose reads fail, is read at most once per interval', async () => {
    const s = store({ w: ['a'] })
    const failures: unknown[] = []
    const set = setOf(s, failures)
    s.as('w')
    s.fail(true)
    for (let i = 0; i < 100; i++) expect(await set.has('w', `guess${i}`, i)).toBe('unsure')
    expect(s.reads).toHaveLength(1)
    expect(failures).toHaveLength(1)
    s.fail(false)
    expect(await set.has('w', 'a', 5_000)).toBe('known')
    expect(s.reads).toHaveLength(2)
  })

  it('a dropped workspace is not read again inside the interval', async () => {
    const s = store({ w1: ['a'], w2: ['b'], w3: ['c'] })
    const set = setOf(s)
    for (const w of ['w1', 'w2', 'w3', 'w1', 'w2', 'w3']) {
      s.as(w)
      await set.has(w, 'guess', 0)
    }
    expect(s.reads).toEqual(['w1', 'w2', 'w3'])
  })

  it('keeps the old set when a read fails, so a hash in it is still known', async () => {
    const s = store({ w: ['a'] })
    const failures: unknown[] = []
    const set = setOf(s, failures)
    s.as('w')
    await set.has('w', 'a', 0)
    s.fail(true)
    expect(await set.has('w', 'a', 60_000)).toBe('known')
    expect(await set.has('w', 'guess', 60_000)).toBe('unsure')
    expect(failures).toHaveLength(1)
  })

  it('drops a token removed elsewhere once the set is TTL old', async () => {
    const s = store({ w: ['a'] })
    const set = setOf(s)
    s.as('w')
    await set.has('w', 'a', 0)
    s.tokens.get('w')!.delete('a')
    expect(await set.has('w', 'a', 59_999)).toBe('known')
    expect(await set.has('w', 'a', 60_000)).toBe('unknown')
  })

  it('keeps a token this process added across a read that started before it', async () => {
    const s = store({ w: ['a'] })
    const set = setOf(s)
    s.as('w')
    await set.has('w', 'a', 0)
    const release = s.hold()
    const reading = set.has('w', 'guess', 5_000)
    // Committed after the read began, so the read does not see it.
    set.add('w', 'mine')
    release()
    await reading
    expect(await set.has('w', 'mine', 6_000)).toBe('known')
  })

  it('keeps at most the cap of workspaces, dropping the least recently known', async () => {
    const s = store({ w1: ['a'], w2: ['b'], w3: ['c'] })
    const set = setOf(s)
    for (const [w, hash] of [
      ['w1', 'a'],
      ['w2', 'b'],
      ['w1', 'a'],
      ['w3', 'c'],
    ]) {
      s.as(w)
      expect(await set.has(w, hash, 0)).toBe('known')
    }
    expect(s.reads).toEqual(['w1', 'w2', 'w3'])
    s.as('w1')
    expect(await set.has('w1', 'a', 0)).toBe('known')
    s.as('w2')
    expect(await set.has('w2', 'b', 5_000)).toBe('known')
    // w1 was kept; w2 was dropped for w3 and is read again.
    expect(s.reads).toEqual(['w1', 'w2', 'w3', 'w2'])
  })

  it('guesses at more workspaces than the cap never push out a set read for a known token', async () => {
    const s = store({ w: ['a', 'b'], g1: ['x'], g2: [], g3: ['y'], g4: [] })
    const set = setOf(s)
    s.as('w')
    expect(await set.has('w', 'a', 0)).toBe('known')
    for (const g of ['g1', 'g2', 'g3', 'g4']) {
      s.as(g)
      expect(await set.has(g, 'guess', 1_000)).toBe('unknown')
    }
    s.as('w')
    expect(await set.has('w', 'b', 2_000)).toBe('known')
    expect(s.reads).toEqual(['w', 'g1', 'g2', 'g3', 'g4'])
  })

  it('a miss on a kept workspace does not make it more recent', async () => {
    const s = store({ w1: ['a'], w2: ['b'], w3: ['c'] })
    const set = setOf(s)
    for (const [w, hash] of [
      ['w1', 'a'],
      ['w2', 'b'],
    ]) {
      s.as(w)
      await set.has(w, hash, 0)
    }
    s.as('w1')
    expect(await set.has('w1', 'guess', 1_000)).toBe('unsure')
    s.as('w3')
    expect(await set.has('w3', 'c', 1_000)).toBe('known')
    // w1 stayed the oldest, so w3 pushed it out and w2 was kept.
    s.as('w2')
    expect(await set.has('w2', 'b', 2_000)).toBe('known')
    expect(s.reads).toEqual(['w1', 'w2', 'w3'])
  })

  it('asks at a workspace never read share one read, and the valid one is known', async () => {
    const s = store({ w: ['a'], r1: ['b'], r2: ['c'] })
    const set = setOf(s)
    for (const [w, hash] of [
      ['r1', 'b'],
      ['r2', 'c'],
    ]) {
      s.as(w)
      await set.has(w, hash, 0)
    }
    s.as('w')
    const release = s.hold()
    const guesses = Array.from({ length: 50 }, (_, i) => set.has('w', `guess${i}`, 0))
    const real = set.has('w', 'a', 0)
    release()
    expect(new Set(await Promise.all(guesses))).toEqual(new Set(['unknown', 'unsure']))
    expect(await real).toBe('known')
    expect(await set.has('w', 'a', 1_000)).toBe('known')
    expect(s.reads).toEqual(['r1', 'r2', 'w'])
  })

  it('keeps a token this process added for a workspace it holds no set for', async () => {
    const s = store({ w: [], g1: ['x'], g2: ['y'], g3: ['z'] })
    const set = setOf(s)
    for (const w of ['w', 'g1', 'g2', 'g3']) {
      s.as(w)
      await set.has(w, 'guess', 0)
    }
    // The workspace's first token, issued here after its guessed-at read.
    s.tokens.get('w')!.add('mine')
    set.add('w', 'mine')
    s.as('w')
    expect(await set.has('w', 'mine', 1_000)).toBe('known')
    expect(s.reads).toEqual(['w', 'g1', 'g2', 'g3'])
  })

  it('keeps a token this process added during a guessed-at read, even with the cap full', async () => {
    const s = store({ w: [], r1: ['b'], r2: ['c'] })
    const set = setOf(s)
    for (const [w, hash] of [
      ['r1', 'b'],
      ['r2', 'c'],
    ]) {
      s.as(w)
      await set.has(w, hash, 0)
    }
    s.as('w')
    const release = s.hold()
    const reading = set.has('w', 'guess', 0)
    // The workspace's first token, committed after the read began.
    s.tokens.get('w')!.add('mine')
    set.add('w', 'mine')
    release()
    expect(await reading).toBe('unknown')
    expect(await set.has('w', 'mine', 1_000)).toBe('known')
    expect(s.reads).toEqual(['r1', 'r2', 'w'])
  })

  it('a guess every interval at a workspace never makes its valid token unsure', async () => {
    const s = store({ w: ['a'], g1: ['x'], g2: [] })
    const set = setOf(s)
    for (let i = 0; i < 5; i++) {
      const t = i * 5_000
      s.as('w')
      expect(await set.has('w', 'guess', t)).toBe('unknown')
      for (const g of ['g1', 'g2']) {
        s.as(g)
        await set.has(g, 'guess', t)
      }
      s.as('w')
      expect(await set.has('w', 'a', t + 1)).toBe('known')
    }
    expect(s.reads.filter((w) => w === 'w')).toHaveLength(5)
  })
})
