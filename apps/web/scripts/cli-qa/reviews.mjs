import assert from 'node:assert/strict'

export async function opreviews({ check, cli, api, boardId, authorId, accessMember }) {
  const read = async (...args) => (await cli(args)).data
  const write = (...args) => read(...args, '--yes')
  const personal = async (...args) => (await cli(['posts', ...args], { key: 'follow' })).data
  const list = await read('suggestions', 'list', '--all', '--limit', '19')
  const [first, second] = list
  const { targetPostId: target, sourcePostId: source } = first
  await check(
    'Page through 105 suggestions with tied timestamps and review one without exposing model notes',
    async () => {
      assert.equal(new Set(list.map((x) => x.id)).size, 105)
      assert.ok(!JSON.stringify(list).includes('internal model notes'))
      assert.deepEqual(
        (await read('suggestions', 'list', '--post-id', source)).map((s) => s.id),
        [first.id]
      )
      await write('suggestions', 'dismiss', first.id)
      assert.equal((await read('suggestions', 'list', '--post-id', source)).length, 0)
      assert.equal((await read('suggestions', 'list', '--status', 'dismissed'))[0].id, first.id)
      await write('suggestions', 'restore', first.id)
    }
  )
  await check(
    'Only active teammates can own a post, and AI backfill can finish on an empty board',
    async () => {
      assert.deepEqual(
        (await read('posts', 'owners')).map((row) => row.principalId),
        [authorId]
      )
      await write('posts', 'update', source, '--owner', authorId)
      const bad = await cli(['posts', 'update', source, '--owner', accessMember, '--yes'], {
        code: 1,
      })
      assert.equal(bad.error.serverCode, 'INVALID_OWNER')
      assert.deepEqual(await write('tags', 'backfill', boardId), {
        scanned: 0,
        tagged: 0,
        hasMore: false,
      })
    }
  )
  await check(
    'Personal email preferences follow merged threads. Feedback alone cannot read or update them',
    async () => {
      assert.equal((await personal('subscription', source)).subscribed, false)
      const prefs = await personal('set-subscription', source, '--level', 'status_only', '--yes')
      assert.equal(prefs.notifyComments, false)
      assert.equal(prefs.notifyStatusChanges, true)
      for (const verb of ['GET', 'PUT']) {
        await api('posts/' + source + '/subscription', {
          method: verb,
          status: 403,
          ...(verb === 'PUT' ? { body: { level: 'none' } } : {}),
        })
      }
      assert.equal((await personal('subscription', source)).level, 'status_only')
      await write(
        'posts',
        'vote-for',
        source,
        '--voter',
        accessMember,
        '--created-at',
        '2023-02-01T03:00:00Z'
      )
      const voters = await read('posts', 'voters', source)
      assert.equal(new Date(voters[0].createdAt).getTime(), Date.parse('2023-02-01T03:00:00Z'))
      await write('comments', 'create', source, '--content', 'Public reply')
      await write(
        'comments',
        'create',
        source,
        '--content',
        'Private reply',
        '--is-private',
        'true'
      )
      const before = await read('posts', 'merge-preview', source, '--into', target)
      assert.equal(before.voteCount, 1)
      assert.equal(before.commentCount, 1)
      assert.equal((await write('suggestions', 'accept', first.id)).accepted, true)
      assert.equal((await personal('subscription', target)).level, 'status_only')
      assert.equal(
        (await personal('set-subscription', target, '--level', 'none', '--yes')).subscribed,
        false
      )
      assert.equal((await personal('subscription', source)).subscribed, false)
    }
  )
  await check(
    'Voter opt-in is explicit and can be withdrawn on the surviving post. Non-voters are refused',
    async () => {
      const args = [
        'posts',
        'set-voter-subscription',
        target,
        '--principal-id',
        accessMember,
        '--level',
      ]
      assert.equal((await cli([...args, 'all', '--yes'], { code: 2 })).error.code, 'invalid_usage')
      await api('posts/' + target + '/voter-subscription', {
        method: 'PUT',
        body: { principalId: accessMember, level: 'all' },
        status: 400,
      })
      const audience = () => read('posts', 'status-audience', target)
      await write(...args, 'none')
      assert.deepEqual(await audience(), { emails: 0, people: 0 })
      await write(...args, 'status_only', '--consent', 'true')
      assert.deepEqual(await audience(), { emails: 1, people: 1 })
      await write(...args, 'none')
      const bad = await cli(
        [
          'posts',
          'set-voter-subscription',
          target,
          '--principal-id',
          authorId,
          '--level',
          'none',
          '--yes',
        ],
        { code: 1 }
      )
      assert.equal(bad.error.serverCode, 'NOT_A_VOTER')
    }
  )
  await check(
    'Preview merges preserve public counts from earlier duplicates and only count each voter once',
    async () => {
      const other = second.sourcePostId
      await write('posts', 'vote-for', other, '--voter', accessMember)
      await write('posts', 'vote-for', other, '--voter', authorId)
      const preview = await read('posts', 'merge-preview', other, '--into', target)
      assert.equal(preview.voteCount, 2)
      assert.equal(preview.commentCount, 1)
      await write('posts', 'merge', other, '--into', target)
      const saved = await read('posts', 'get', target)
      assert.equal(saved.voteCount, preview.voteCount)
      assert.equal(saved.commentCount, preview.commentCount)
      await write('posts', 'unvote-for', target, '--voter', accessMember)
      assert.equal((await read('posts', 'get', target)).voteCount, 1)
      await write('posts', 'unmerge', other)
    }
  )
}
