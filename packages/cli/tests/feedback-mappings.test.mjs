import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { sandbox } from './helpers.mjs'

const inspect = ['import', 'inspect', 'export']
const targetBoardId = 'board_01h455vb4pex5vsknk084sn02q'
const target = { source: 'csv:team', targetBoardId }
const read = async (dir, name) => JSON.parse(await readFile(join(dir, name), 'utf8'))

test('generated mappings never count voter rows and still require explicit exclusions', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file('export/votes.csv', 'post_id,voter_id\np1,v1\np1,v2\n')
  for (const count of [undefined, '', 0, 17]) {
    const name = 'template-' + count + '.json'
    const total = count !== undefined
    await file(
      'export/posts.csv',
      total
        ? 'id,title,author_name,vote_count\np1,Request,Writer,' + count + '\n'
        : 'id,title,author_name\np1,Request,Writer\n'
    )
    const result = await cli([...inspect, '--write-map', name])
    assert.equal(result.data.coverage.namedVotes, 2)
    assert.equal(result.data.inventory.historicalVotes, count === '' ? undefined : count)
    assert.match(result.data.issues[0].message, /--map with --posts-only/)
    const template = await read(cwd, name)
    assert.equal(template.votes, typeof count === 'number' ? 'counts_only' : 'none')
    await file('map.json', JSON.stringify({ ...template, ...target }))
    const check = [...inspect, '--map', 'map.json']
    const blocked = await cli(check)
    assert.equal(blocked.meta.planning.status, 'needs_review')
    assert.match(blocked.meta.planning.message, /--posts-only/)
    const ready = await cli([...check, '--posts-only'])
    assert.equal(ready.meta.planning.status, 'ready')
    assert.equal(ready.meta.uploaded, false)
  }
})

test('a map saved before repairing invalid vote totals still selects the corrected counts', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  const csv = 'id,title,author_name,vote_count\n1,Request,Writer,3.0\n2,Other,Writer,7.0'
  await file('export/posts.csv', csv)
  await file('export/votes.csv', 'post_id,voter_id\n1,first')
  const invalid = await cli([...inspect, '--write-map', 'template.json'], { code: 1 })
  assert.equal(invalid.data.issueCounts.invalid_votes, 2)
  assert.equal(invalid.data.inventory.historicalVotes, undefined)
  const template = await read(cwd, 'template.json')
  assert.equal(template.votes, 'counts_only')
  await file('omit.json', JSON.stringify({ ...template, ...target, votes: 'none' }))
  await cli([...inspect, '--map', 'omit.json', '--write-map', 'copy.json'], { code: 1 })
  assert.equal((await read(cwd, 'copy.json')).votes, 'none')
  await file('map.json', JSON.stringify({ ...template, ...target }))
  await file('export/posts.csv', csv.replaceAll('.0', ''))
  const ready = await cli([...inspect, '--map', 'map.json', '--posts-only'])
  assert.equal(ready.meta.planning.status, 'ready')
  assert.equal(ready.data.inventory.historicalVotes, 10)
  const omitted = await cli([...inspect, '--map', 'omit.json', '--posts-only'])
  assert.equal(omitted.meta.planning.status, 'ready')
  assert.equal(omitted.data.issueCounts.excluded_vote_totals, 1)
})

test('a hidden heading can be ignored without matching a different column after an edit', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  const heading = 'Survey'.repeat(24)
  const table = (name) =>
    'id,title,author_name,' + name + ',API key,#4\np1,Post,Writer,private-answer,value1,value2\n'
  await file('export/posts.csv', table(heading))
  const result = await cli([...inspect, '--write-map', 'template.json'])
  const template = await read(cwd, 'template.json')
  assert.deepEqual(result.data.mappings, template.columns)
  const keys = Object.keys(template.columns).filter((key) => key.startsWith('@'))
  assert.match(keys[0], /^@column:4:[a-f0-9]{16}$/)
  assert.match(keys[1], /^@column:5:[a-f0-9]{16}$/)
  assert.equal(template.columns[keys[0]], 'ignore')
  assert.equal(template.columns['#4'], 'ignore')
  await file('map.json', JSON.stringify({ ...template, ...target }))
  const check = [...inspect, '--map', 'map.json']
  const ready = await cli(check)
  assert.equal(ready.meta.planning.status, 'ready')
  assert.doesNotMatch(
    JSON.stringify([template, result, ready]),
    /Survey|API key|private-answer|value1/
  )
  const human = await cli([...check, '--human'])
  assert.doesNotMatch(human.stdout, /Survey|API key|private-answer|value1/)
  for (const changed of [
    table(heading + '?'),
    table(heading).replace('author_name,' + heading, heading + ',author_name'),
  ]) {
    await file('export/posts.csv', changed)
    const stale = await cli(check, { code: 1 })
    assert.equal(stale.data.issueCounts.unknown_column, 1)
    assert.match(stale.data.issues[0].message, /--write-map/)
    assert.equal(stale.meta.planning.status, 'blocked')
  }
})

test('mappings across files keep distinct hidden keys and consistent normalized headings', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file('export/first.csv', 'id,title,Author Name,Contact\n1,A,Writer,x')
  await file('export/second.csv', 'id,title,author_name,Contact@\n2,B,Writer,y')
  await file('export/third.csv', 'id,title,author_name,Password\n3,C,Writer,z')
  await cli([...inspect, '--write-map', 'template.json'])
  const map = { ...(await read(cwd, 'template.json')), ...target }
  assert.equal(Object.keys(map.columns).filter((key) => key.startsWith('@column:4:')).length, 2)
  await file('map.json', JSON.stringify(map))
  const check = [...inspect, '--map', 'map.json']
  assert.equal((await cli(check)).meta.planning.status, 'ready')
  map.columns['Author Name'] = 'ignore'
  await file('map.json', JSON.stringify(map))
  assert.match((await cli(check, { code: 2 })).error.message, /Conflicting mappings/)
})

test('only an explicit private map includes feedback labels and keeps existing choices', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file(
    'export/posts.csv',
    'id,title,author_name,status,board,votes\n1,Example,Writer,Needs triage,Backend,2\n2,Other,Writer,Planned,Mobile,3\n3,One,Writer,user@example.test,API key management,1'
  )
  const plain = await cli([...inspect, '--write-map', 'plain.json'])
  const initial = await read(cwd, 'plain.json')
  assert.deepEqual([initial.statuses, initial.boards], [{}, {}])
  await file(
    'current.json',
    JSON.stringify({
      ...initial,
      ...target,
      votes: 'none',
      statuses: { Planned: 'queued' },
      boards: { Mobile: targetBoardId },
    })
  )
  const result = await cli([
    ...inspect,
    '--map',
    'current.json',
    '--include-labels',
    '--write-map',
    'edit.json',
    '--report',
    'report.json',
  ])
  const edited = await read(cwd, 'edit.json')
  if (process.platform !== 'win32')
    assert.equal((await stat(join(cwd, 'edit.json'))).mode & 0o777, 0o600)
  assert.equal(edited.votes, 'none')
  assert.equal(edited.statuses.Planned, 'queued')
  assert.equal(edited.statuses['Needs triage'], 'Needs triage')
  assert.equal(edited.boards.Backend, '')
  assert.equal(edited.boards.Mobile, targetBoardId)
  assert.match(JSON.stringify(edited), /@board:[a-f0-9]{16}/)
  assert.match(JSON.stringify(edited), /@status:[a-f0-9]{16}/)
  assert.doesNotMatch(JSON.stringify(edited), /user@example|API key|Writer|Example/)
  assert.doesNotMatch(
    JSON.stringify([plain, initial, result, await read(cwd, 'report.json')]),
    /Needs triage|Backend|Mobile|Planned|user@example|API key|Writer/
  )
  assert.equal(result.meta.planning.status, 'needs_review')
  for (const key of Object.keys(edited.boards)) edited.boards[key] = targetBoardId
  await file('final.json', JSON.stringify(edited))
  assert.equal((await cli([...inspect, '--map', 'final.json'])).meta.planning.status, 'ready')
  await cli([...inspect, '--include-labels'], { code: 2 })
  await file('a.md', '# Example')
  await cli(['import', 'inspect', 'a.md', '--include-labels', '--write-map', 'docs.json'], {
    code: 2,
  })
  await assert.rejects(stat(join(cwd, 'docs.json')), { code: 'ENOENT' })
})

test('older normalized choices survive a hidden heading and the next single-board batch', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file(
    'export/posts.csv',
    'id,title,author_name,"Detailed\nfeedback",board\n1,Test,Writer,Body,Backend'
  )
  await file(
    'old.json',
    JSON.stringify({
      ...target,
      version: 1,
      visibility: 'private',
      columns: { 'Detailed feedback': 'content' },
      boards: { Mobile: targetBoardId },
    })
  )
  const checked = await cli([
    ...inspect,
    '--map',
    'old.json',
    '--write-map',
    'next.json',
    '--include-labels',
  ])
  assert.equal(checked.meta.planning.status, 'needs_review')
  assert.match(checked.meta.planning.message, /--include-labels/)
  const next = await read(cwd, 'next.json')
  assert.deepEqual(next.boards, { Mobile: targetBoardId, Backend: '' })
  const key = Object.keys(next.columns).find((name) => name.startsWith('@column:4:'))
  assert.equal(next.columns[key], 'content')
  assert.doesNotMatch(JSON.stringify(next), /Detailed/)
  next.boards.Backend = targetBoardId
  await file('final.json', JSON.stringify(next))
  const ready = await cli([...inspect, '--map', 'final.json'])
  assert.equal(ready.meta.planning.status, 'ready')
  assert.equal(ready.data.mappings[key], 'content')
})

test('a hidden JSON Lines key uses field order across the whole table', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file(
    'export/posts.jsonl',
    [
      { id: '1', title: 'A', author_name: 'Author' },
      { 'Extra@': 'answer', author_name: 'Author', title: 'B', id: '2' },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')
  )
  await cli([...inspect, '--write-map', 'template.json'])
  const template = await read(cwd, 'template.json')
  assert.match(JSON.stringify(template.columns), /"@column:4:[a-f0-9]{16}":"ignore"/)
  assert.doesNotMatch(JSON.stringify(template), /Extra@|answer/)
  await file('map.json', JSON.stringify({ ...template, ...target }))
  assert.equal((await cli([...inspect, '--map', 'map.json'])).meta.planning.status, 'ready')
})

test('the guides point TSV, JSON and Excel users to supported inputs', async (t) => {
  const { cli, file } = await sandbox(t)
  const tsv = await cli(['guide', 'import', 'tsv'])
  assert.equal(tsv.data.id, 'csv')
  assert.equal(tsv.data.support, 'inspect')
  const sheet = await cli(['guide', 'import', 'spreadsheet'])
  assert.match(sheet.data.guidance, /quackback import inspect posts\.tsv/)
  await file('posts.tsv', 'id\ttitle\tauthor_name\n1\tNew\tAuthor')
  await cli(['import', 'inspect', 'posts.tsv', '--from', 'tsv'])
  assert.match((await cli(['guide', 'import', 'json'])).data.request, /array of flat objects/)
  const intermediate = await cli(['guide', 'import', 'intermediate'])
  assert.doesNotMatch(intermediate.data.request, /Bun/)
  assert.match(intermediate.data.check, /--posts-only.*import inspect --map.*import plan --map/)
})
