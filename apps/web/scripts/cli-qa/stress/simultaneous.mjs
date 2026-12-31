// Two valid reviews can each be correct at preview time. Applying the other
// one must never partially overwrite a completed review, regardless of order.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { formats, rows, table } from './generate.mjs'
import { withKeyring, supportsProfiles } from '../terminal.mjs'

async function together(actions) {
  const results = await Promise.allSettled(actions)
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  return results.map((r) => r.value)
}

function decide(pair, plans) {
  const successes = pair.filter((r) => !r.error)
  assert.equal(successes.length, 1, 'one overlapping review committed')
  const winner = pair.indexOf(successes[0])
  const loser = 1 - winner
  assert.equal(pair[winner].data.runId, plans[winner].planId, 'winning review receipt')
  assert.equal(pair[loser].error.code, 'stale_plan', 'losing review should be refreshed')
  return { winner, loser }
}

async function overlap({ cli, phase, boardId, sql, r, seed, file }) {
  const size = [3, 11, 67, 129, 251, 500][(seed - 1) % 6]
  const common = 1 + r.int(size - 1)
  const apart = 3 + r.int(40)
  const all = rows(seed, 2 * size - common + apart)
  const groups = [
    all.slice(0, size),
    all.slice(size - common, 2 * size - common),
    all.slice(-apart),
  ]
  await file('map.json', {
    version: 1,
    source: 'feedback:simultaneous',
    columns: {},
    targetBoardId: boardId,
    visibility: 'private',
    votes: 'counts_only',
  })
  const specs = []
  for (const [i, batch] of groups.entries()) {
    const input = table(seed + i, formats[(seed + i) % formats.length], r.shuffle(batch))
    const path = i + '-' + input.filename
    await file(path, input.text)
    specs.push([path, '--from', input.from, '--map', 'map.json'])
  }
  const stage = async (i, label = i) =>
    (await cli(['import', 'plan', ...specs[i], '--out', label + '.json'])).data
  const apply = (label, exit = 0) => cli(['import', 'apply', label + '.json', '--yes'], { exit })
  const verify = async (id, count) => {
    const check = await cli(['import', 'verify', id])
    assert.equal(check.meta.matched, count, 'all records matched')
    assert.equal(new Set(check.data.records.map((x) => x.targetId)).size, count, 'unique targets')
  }
  phase('three independent reviews')
  const plans = await together([stage(0), stage(1), stage(2)])
  for (const [i, plan] of plans.entries())
    assert.equal(plan.totals.create, groups[i].length, 'created before concurrent changes')
  phase('apply overlapping and independent reviews simultaneously')
  const result = await together([apply(0, [0, 1]), apply(1, [0, 1]), apply(2)])
  const { winner, loser } = decide(result.slice(0, 2), plans)
  assert.equal(result[2].data.runId, plans[2].planId, 'independent review applied')
  async function checkDatabase(records) {
    const stored = await sql.unsafe('SELECT title,content,vote_count FROM posts ORDER BY title')
    assert.equal(stored.length, records.length, 'transaction has exactly the expected rows')
    const byTitle = new Map(records.map((v) => [v.title, v]))
    for (const p of stored) {
      const expected = byTitle.get(p.title)
      assert.ok(expected, 'one target per title')
      assert.equal(p.content, expected.content, 'saved body')
      assert.equal(p.vote_count, expected.vote_count, 'saved votes')
      byTitle.delete(p.title)
    }
    assert.equal(byTitle.size, 0, 'all expected posts found')
  }
  phase('verify atomicity before merging the rest')
  await checkDatabase([...groups[winner], ...groups[2]])
  const next = await stage(loser, 'replanned')
  assert.deepEqual(
    next.totals,
    { rows: size, create: size - common, unchanged: common },
    'same source across file formats'
  )
  phase('compete on the same unapplied plan and replay an earlier receipt')
  const duplicates = await together([apply('replanned'), apply('replanned'), apply(winner)])
  for (const request of duplicates.slice(0, 2))
    assert.equal(request.data.runId, next.planId, 'same plan gives one receipt')
  assert.equal(duplicates[2].data.runId, plans[winner].planId, 'earlier receipt preserved')
  await verify(plans[winner].planId, size)
  await verify(plans[2].planId, apart)
  await verify(next.planId, size)
  await checkDatabase(all)
  return {
    created: all.length,
    overlap: common,
    unchanged: next.totals.unchanged,
    stale: 1,
    concurrentApplies: 6,
    verified: 2 * size + apart,
    winner,
  }
}

export const simultaneous = {
  overlap: { optIn: true, fixture: 'imports', run: overlap },
}

async function simultaneousDrafts({
  cli,
  write,
  phase,
  r,
  seed,
  dir,
  categoryId,
  authorId,
  sql,
  file,
}) {
  const count = [3, 9, 24, 63, 128, 251][(seed - 1) % 6]
  await file('articles.json', {
    version: 1,
    source: 'docs:simultaneous',
    columns: {},
    targetCategoryId: categoryId,
    authorId,
  })
  await mkdir(join(dir, 'manual'))
  const ids = Array.from({ length: count }, (_, i) => String(i + 1).padStart(3, '0'))
  const mark = (edition, i) => 'Edition ' + edition + ' • ' + seed + ' • ' + i
  const propose = async (edition) => {
    for (const i of ids)
      await file(
        'manual/page-' + i + '.md',
        '# Topic ' + i + '\n\n' + mark(edition, i) + '\n\nKeep **all** the examples.\n'
      )
    return (
      await cli([
        'docs',
        'plan',
        'manual',
        '--from',
        'markdown',
        '--map',
        'articles.json',
        '--out',
        edition + '.json',
      ])
    ).data
  }
  const commit = (edition, exit = 0) => cli(['docs', 'apply', edition + '.json', '--yes'], { exit })
  const receipt = async (plan, exit = 0) =>
    (await cli(['import', 'verify', plan.planId], { exit })).data
  phase('initial draft publication state')
  const initial = await propose('base')
  await commit('base')
  const before = await receipt(initial)
  assert.equal(before.matched, count, 'all initial drafts verified')
  phase('review both proposals on the same original version')
  const labels = ['A', 'B']
  const proposals = [await propose('A'), await propose('B')]
  for (const [j, proposal] of proposals.entries()) {
    assert.deepEqual(
      proposal.totals,
      { rows: count, create: 0, unchanged: 0, update: count },
      'full draft replacement'
    )
    const choice = r.int(count)
    const diff = (await cli(['docs', 'diff', labels[j] + '.json', '--record', String(choice + 1)]))
      .data
    assert.equal(diff.articleId, before.records[choice].targetId, 'same destination')
    assert.ok(
      diff.before.content.includes(mark('base', ids[choice])),
      'review the previous content'
    )
    assert.ok(
      diff.source.content.includes(mark(labels[j], ids[choice])),
      'review the proposed edition'
    )
  }
  phase('commit simultaneous draft updates')
  const results = await together(labels.map((label) => commit(label, [0, 1])))
  const { winner } = decide(results, proposals)
  const after = await receipt(proposals[winner])
  assert.equal(after.matched, count, 'all committed drafts match')
  for (const [i, record] of after.records.entries()) {
    assert.equal(record.action, 'updated', 'changed in place')
    assert.equal(record.targetId, before.records[i].targetId, 'same identity')
    assert.equal(record.targetPath, before.records[i].targetPath, 'stable link')
  }
  assert.equal((await receipt(initial, 11)).matched, 0, 'old receipt no longer matches')
  const stored = async () =>
    sql.unsafe(
      'SELECT id,content,published_at,slug,url_id,text_revision FROM kb_articles ORDER BY title'
    )
  const snapshot = await stored()
  assert.equal(snapshot.length, count, 'one set of articles')
  for (const [i, row] of snapshot.entries()) {
    assert.ok(row.content.includes(mark(labels[winner], ids[i])), 'exactly one edition survives')
    assert.equal(row.published_at, null, 'still a draft')
  }
  phase('an intervening editorial change must prevent a partial batch update')
  await propose('next')
  const chosen = r.int(count)
  await write(
    'articles',
    'update',
    after.records[chosen].targetId,
    '--content',
    'Manually revised.'
  )
  const attempted = await commit('next', 1)
  assert.equal(
    attempted.error.serverCode,
    'IMPORT_TARGET_CHANGED',
    'editorial conflict is explicit'
  )
  const final = await stored()
  assert.equal(final.length, count, 'all articles preserved')
  for (const [i, row] of final.entries()) {
    if (i === chosen)
      assert.ok(row.content.includes('Manually revised.'), 'editorial change survives')
    else assert.deepEqual({ ...row }, { ...snapshot[i] }, 'untouched article preserved')
  }
  return {
    created: count,
    updated: count,
    stableUrls: count,
    stale: 1,
    editorialChanges: 1,
    protectedRows: count,
    winner,
  }
}

simultaneous.drafteditions = { optIn: true, fixture: 'docs', run: simultaneousDrafts }

// Multiple active servers, one private profile store. The order in which
// config changes win a lock is not specified; the destination of every
// explicitly addressed operation is.
simultaneous.profiles = {
  fixture: 'profiles',
  optIn: true,
  async run({ seed, cli, r, phase, multi, env }) {
    assert.ok(supportsProfiles, 'requires Linux and a temporary Secret Service')
    const prefix = 'Lab' + seed + 'W'
    let busy = 0,
      posted = 0,
      compared = 0
    await multi(['second', 'opdocs', 'opfeedback'], async (group) => {
      assert.equal(
        new Set(group.map((w) => w.workspaceId)).size,
        4,
        'distinct workspace identities'
      )
      await withKeyring(env, async (keyring) => {
        const run = (args, opts = {}) => cli(args, { key: null, keyring, ...opts })
        const named = (w, args) =>
          run(r.int(2) ? ['--profile', w.name, ...args] : [...args, '--profile', w.name])
        async function editProfiles(action) {
          const order = r.shuffle(group)
          const results = await together(order.map((w) => action(w, [0, 1])))
          for (const [i, res] of results.entries()) {
            if (res.error) {
              assert.equal(
                res.error.code,
                'config_busy',
                'clear conflict on simultaneous profile edits'
              )
              busy++
              await action(order[i], 0)
            }
          }
        }
        phase('save four verified profiles concurrently')
        await editProfiles((w, exit) =>
          run(['auth', 'login', '--profile', w.name, '--url', w.origin, '--with-token'], {
            input: w.keys.admin + '\n',
            exit,
          })
        )
        const { data: saved } = await run(['auth', 'list'])
        assert.deepEqual(
          saved.map((p) => p.name).sort(),
          group.map((w) => w.name).sort(),
          'no lost profile'
        )
        assert.equal(saved.filter((p) => p.active).length, 1, 'exactly one default')
        const expected = new Map(group.map((w) => [w.name, []]))
        for (let round = 1; round <= 4; round++) {
          const next = r.pick(group)
          phase('switch during simultaneous writes ' + round)
          const create = async (w) => {
            const title = prefix + w.name + ' item ' + round
            const { data: post } = await named(w, [
              'posts',
              'create',
              '--title',
              title,
              '--board',
              w.boardId,
              '--yes',
            ])
            assert.equal(post.title, title, 'created title')
            expected.get(w.name).push(title)
            posted++
          }
          await together([run(['auth', 'switch', next.name]), ...r.shuffle(group).map(create)])
          const active = await run(['auth', 'status'])
          assert.equal(active.data.identity.workspaceId, next.workspaceId, 'active workspace')
          phase('compare parallel reads with each physical database ' + round)
          const inspect = async (w) => {
            const titles = expected.get(w.name).toSorted()
            const { data: listed } = await named(w, ['posts', 'list', '--search', prefix])
            assert.deepEqual(
              listed.map((row) => row.title).sort(),
              titles,
              'profile sees its own posts'
            )
            const stored = await w.sql.unsafe(
              'SELECT title FROM posts WHERE title LIKE $1 ORDER BY title',
              [prefix + '%']
            )
            assert.deepEqual(
              stored.map((v) => v.title),
              titles,
              'only the intended server was written'
            )
            compared += titles.length
          }
          await together(r.shuffle(group).map(inspect))
        }
        phase('remove all local profiles concurrently')
        await editProfiles((w, exit) => run(['auth', 'logout', '--profile', w.name], { exit }))
        assert.deepEqual((await run(['auth', 'list'])).data, [], 'no saved profiles left')
      })
    })
    return { workspaces: 4, posted, compared, profileRetries: busy, switches: 4 }
  },
}
