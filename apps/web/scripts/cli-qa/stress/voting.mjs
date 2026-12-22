import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { uuid } from '../common.mjs'

// Half of the cases hold an ordinary row lock for part of a second to line up
// competing writers. The paired case uses the same inputs without a barrier.
// Odd sizes also exercise both public IDs of the same merged feedback thread.
async function voteContention(w) {
  const { sql, authorId, signal, phase, seed: round } = w
  const [info] = await sql`select current_database() db`
  assert.match(info.db, /^qb_cli_test_[0-9a-f]{12}_opdocs$/)
  const sizes = [2, 3, 4, 5, 6, 7, 8, 9, 10]
  const size = sizes[Math.floor((round - 1) / 2) % sizes.length]
  const lock = round % 2 === 1,
    merged = size % 2 === 1
  const events = []
  let used = 1,
    pacingMs = 0
  // A write can require a workspace identity read as well. Leave enough
  // headroom for the whole group before opening its transaction.
  async function reserve(n) {
    if (used + n <= 36) return
    phase('wait for the next API request window')
    const began = Date.now()
    await pause(61000, undefined, { signal })
    pacingMs += Date.now() - began
    used = 0
  }
  async function cli(...args) {
    used++
    return (await w.cli(args)).data
  }
  const write = (...args) => cli(...args, '--yes')
  phase('create')
  const statuses = await cli('statuses', 'list')
  const planned = statuses.find((x) => x.slug === 'planned').id
  const post = await write(
    'posts',
    'create',
    '--board',
    w.boardId,
    '--title',
    'Shared request ' + round,
    '--content',
    'Synthetic feedback for simultaneous edits.'
  )
  const id = post.id,
    key = uuid(id)
  let alias = id
  if (merged) {
    phase('merge a duplicate into the working post')
    const secondary = await write(
      'posts',
      'create',
      '--board',
      w.boardId,
      '--title',
      'Another request ' + round,
      '--content',
      'Same feedback, separate post.'
    )
    const undone = await write('posts', 'vote', secondary.id)
    assert.equal(undone.voteCount, 0)
    await write('posts', 'merge', secondary.id, '--into', id)
    alias = secondary.id
    const [row] = await sql.unsafe('SELECT canonical_post_id FROM posts WHERE id=$1', [uuid(alias)])
    assert.equal(row.canonical_post_id.replaceAll('-', ''), key)
  }
  const via = (i) => (i % 2 === 0 ? id : alias)
  const voters = []
  for (let i = 0; i < size; i++) {
    const user = await write(
      'users',
      'identify',
      '--email',
      'reader' + i + '@example.test',
      '--name',
      'Reader ' + i
    )
    voters.push(user.principalId)
  }
  assert.equal(new Set(voters).size, size)
  const vote = (who, add = true, viaId = id) =>
    write('posts', add ? 'vote-for' : 'unvote-for', viaId, '--voter', who)
  async function check(votes, visible, notes) {
    const [row] = await sql.unsafe(
      'SELECT title, status_id,vote_count,comment_count,' +
        '(SELECT count(*)::int FROM post_votes WHERE post_id=p.id) AS votes,' +
        '(SELECT count(DISTINCT principal_id)::int FROM post_votes WHERE post_id=p.id) AS voters,' +
        '(SELECT count(*)::int FROM post_comments WHERE post_id=p.id AND deleted_at IS NULL AND NOT is_private) AS public,' +
        '(SELECT count(*)::int FROM post_comments WHERE post_id=p.id AND deleted_at IS NULL AND is_private) AS notes ' +
        'FROM posts p WHERE id=$1',
      [key]
    )
    assert.equal(row.votes, votes)
    assert.equal(row.vote_count, votes)
    assert.equal(row.voters, votes)
    assert.equal(row.public, visible)
    assert.equal(row.comment_count, visible)
    assert.equal(row.notes, notes)
    return row
  }
  // One normal, short row lock makes the queued case reproducible. The next
  // round uses the same inputs with no coordination outside the CLI processes.
  async function together(name, jobs) {
    await reserve(jobs.length + 2)
    phase(name)
    let pending,
      waiting = 0
    const run = () => Promise.allSettled(jobs.map((fn) => fn()))
    const begin = performance.now()
    if (lock) {
      await sql.begin(async (tx) => {
        await tx.unsafe('SELECT id FROM posts WHERE id=$1 FOR NO KEY UPDATE', [key])
        pending = run()
        const end = performance.now() + 2500
        while (performance.now() < end) {
          await pause(30)
          await tx`select pg_stat_clear_snapshot()`
          const [count] = await tx`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()`
          waiting = Math.max(waiting, count.n)
          if (waiting >= Math.min(jobs.length, 5)) break
        }
      })
    } else pending = run()
    const results = await pending
    events.push({ name, jobs: jobs.length, waiting, ms: Math.round(performance.now() - begin) })
    const error = results.find((x) => x.status !== 'fulfilled')
    if (error) throw error.reason
    return results.map((r) => r.value)
  }
  await check(1, 0, 0)
  const duplicates = await together(
    'sameVote',
    voters.map((_, i) => () => vote(authorId, true, via(i)))
  )
  assert.equal(duplicates.filter((v) => v.voted === true).length, 1)
  assert.equal(duplicates.filter((v) => v.voted === false).length, size - 1)
  assert.equal(duplicates.find((v) => v.voted).voteCount, 2)
  for (const v of duplicates)
    assert.equal(v.voteCount, 2, 'repeat vote should see the updated count')
  await check(2, 0, 0)
  const fresh = await vote(authorId)
  assert.equal(fresh.voted, false)
  assert.equal(fresh.voteCount, 2)
  await together(
    'sameRemoval',
    voters.map((_, i) => () => vote(authorId, false, via(i)))
  )
  await check(1, 0, 0)
  const toggles = []
  for (const active of [true, false]) {
    await check(active ? 1 : 0, 0, 0)
    const switched = await together(
      active ? 'toggleStartingOn' : 'toggleStartingOff',
      voters.map((_, i) => () => write('posts', 'vote', via(i)))
    )
    const after = size % 2 === 0 ? active : !active
    const added = switched.filter((x) => x.voted === true).length
    assert.equal(added, active ? Math.floor(size / 2) : Math.ceil(size / 2))
    for (const v of switched) {
      assert.equal(typeof v.voted, 'boolean')
      assert.equal(v.voteCount, Number(v.voted), 'toggle state agrees with count')
    }
    await check(Number(after), 0, 0)
    toggles.push({ initial: Number(active), added, removed: size - added, final: Number(after) })
    if (after === active) {
      const next = await write('posts', 'vote', id)
      assert.equal(next.voteCount, Number(!active))
    }
  }
  await check(1, 0, 0)
  const distinct = await together(
    'distinctVotes',
    voters.map((who, i) => () => vote(who, true, via(i)))
  )
  assert.equal(distinct.filter((v) => v.voted === true).length, size)
  assert.deepEqual(
    distinct.map((v) => v.voteCount).sort((a, b) => a - b),
    voters.map((_, i) => i + 2)
  )
  await check(1 + size, 0, 0)
  const created = await together(
    'addComments',
    voters.map(
      (_, i) => () =>
        write(
          'comments',
          'create',
          id,
          '--is-private',
          String(i % 2 === 1),
          '--content',
          'Entry ' + i + ' for round ' + round
        )
    )
  )
  assert.equal(new Set(created.map((c) => c.id)).size, size)
  await check(1 + size, Math.ceil(size / 2), Math.floor(size / 2))
  const title = 'Renamed request ' + round
  const cut = Math.floor(size / 2)
  await together('mixed', [
    () => write('posts', 'update', id, '--title', title),
    () => write('posts', 'update', id, '--status', planned, '--notify', 'false'),
    ...created.slice(0, cut).map((c) => () => write('comments', 'delete', c.id)),
    ...voters.slice(0, cut).map((who) => () => vote(who, false)),
  ])
  const live = Math.ceil(size / 2) - Math.ceil(cut / 2)
  const notes = Math.floor(size / 2) - Math.floor(cut / 2)
  async function confirm() {
    const row = await check(1 + size - cut, live, notes)
    assert.equal(row.title, title)
    assert.equal(row.status_id.replaceAll('-', ''), uuid(planned))
    const current = await cli('posts', 'get', id)
    assert.equal(current.title, title)
    assert.equal(current.statusId, planned)
    assert.equal(current.voteCount, 1 + size - cut)
    const people = await sql.unsafe(
      'SELECT principal_id FROM post_votes WHERE post_id=$1 ORDER BY principal_id',
      [key]
    )
    const selected = new Set(people.map((x) => x.principal_id.replaceAll('-', '')))
    for (const [i, who] of voters.entries()) assert.equal(selected.has(uuid(who)), i >= cut)
    const remaining = await sql.unsafe(
      'SELECT id,is_private FROM post_comments WHERE post_id=$1 AND deleted_at IS NULL',
      [key]
    )
    const saved = new Map(remaining.map((x) => [x.id.replaceAll('-', ''), x.is_private]))
    for (const [i, c] of created.entries())
      assert.equal(saved.get(uuid(c.id)), i < cut ? undefined : i % 2 === 1)
  }
  phase('beforeRestart')
  await confirm()
  phase('restart')
  await w.restart()
  phase('afterRestart')
  await confirm()
  return { size, lock, merged, pacingMs, events, toggles, live, notes, keptVotes: 1 + size - cut }
}

export const voteContentionCase = { fixture: 'opdocs', run: voteContention, optIn: true }
