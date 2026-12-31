import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export async function discovery({ cli, check, origin, api }) {
  const offline = { key: null }
  await check('Human and agent onboarding works before login', async () => {
    const flags = ['--help', '--json']
    const help = await cli(flags, offline)
    assert.match(help.data.help, /Start offline/)
    const list = await cli(['commands', '--search', 'How do I import a CSV?'], offline)
    assert.deepEqual(list.data[0].path, ['import', 'inspect'])
    const human = await cli(['commands', 'posts', 'list'], { ...offline, human: true })
    assert.match(human.stdout, /voteCount/)
    assert.match(human.stdout, /read:feedback/)
    const group = (await cli(['commands', 'posts'], offline)).data
    for (const action of ['list', 'get', 'create', 'update', 'merge', 'delete'])
      assert.ok(
        group.some((c) => c.path[1] === action),
        action
      )
    const nested = await cli(['help', 'import', 'plan'], offline)
    assert.match(nested.data.help, /Usage: quackback import plan/)
    const doctor = await cli(['doctor', '--url', origin], offline)
    assert.equal(doctor.data.status, 'unconfigured')
    assert.equal(doctor.data.identity, null)
    assert.equal(
      (await cli(['posts', 'list'], { ...offline, code: 3 })).error.code,
      'credentials_required'
    )
  })
  await check(
    'The running server documents all reviewed operations and cursor errors',
    async () => {
      const manifest = JSON.parse(
        await readFile(
          new URL('../../../../packages/cli/src/api/manifest.json', import.meta.url),
          'utf8'
        )
      )
      const spec = await api('openapi/json', { key: null })
      for (const [operation, policy] of Object.entries(manifest)) {
        const [method, path] = operation.split(' ')
        const endpoint = spec.paths[path]?.[method.toLowerCase()]
        assert.ok(endpoint, operation)
        const schema = (code) => endpoint.responses[code]?.content?.['application/json']?.schema
        const success = Object.keys(endpoint.responses).filter((code) => /^2\d\d$/.test(code))
        assert.ok(success.length, operation)
        for (const code of success) {
          if (code === '204') {
            assert.equal(endpoint.responses[code].content, undefined, operation)
          } else if (operation === 'GET /exports/{exportId}/download' && code === '200') {
            const zip = endpoint.responses[code].content?.['application/zip']?.schema
            assert.equal(zip?.type, 'string', operation)
            assert.equal(zip?.format, 'binary', operation)
          } else {
            assert.ok(schema(code), operation + ' response ' + code)
          }
        }
        if (policy.scope?.startsWith('read:')) assert.ok(schema(403), operation)
        if (path.startsWith('/help-center/')) assert.ok(schema(404), operation)
        if (operation === 'GET /help-center/articles') {
          assert.match(JSON.stringify(schema(200)), /"searchMode"/)
        }
        if (policy.pagination === 'cursor') {
          const params = Object.fromEntries(endpoint.parameters.map((p) => [p.name, p.schema]))
          const scrollback = operation === 'GET /tickets/{ticketId}/messages'
          const fixedPageSize = scrollback || operation === 'GET /integration-sync'
          assert.equal(params[scrollback ? 'before' : 'cursor']?.type, 'string', operation)
          if (fixedPageSize) assert.equal(params.limit, undefined, operation)
          else assert.equal(params.limit?.maximum, 100, operation)
          if (
            ['GET /posts', 'GET /tickets', 'GET /changelog', 'GET /help-center/articles'].includes(
              operation
            ) ||
            params.strictCursor
          ) {
            assert.equal(params.strictCursor.default, false)
            assert.match(JSON.stringify(schema(400)), /INVALID_CURSOR/)
          }
        }
      }
    }
  )
  await check('All command descriptions match installed help, flags and effects', async () => {
    const index = (await cli(['commands'], offline)).data
    const groups = []
    for (const group of new Set(index.map((c) => c.path[0])))
      groups.push((await cli(['commands', group], offline)).data)
    const data = groups.flat()
    assert.equal(data.length, index.length)
    const manifest = JSON.parse(
      await readFile(
        new URL('../../../../packages/cli/src/api/manifest.json', import.meta.url),
        'utf8'
      )
    )
    const paths = new Set(data.map((c) => c.path.join(' ')))
    const catalog = await cli(['api', 'list'], offline)
    assert.equal(catalog.data.length, Object.keys(manifest).length)
    for (const row of catalog.data) {
      const entry = manifest[row.method + ' ' + row.path]
      assert.ok(entry)
      assert.equal(entry.permission, row.permission)
      assert.equal(entry.scope, row.scope)
      assert.ok(paths.has(row.command), row.command)
    }
    assert.equal(new Set(data.map((c) => c.path.join(' '))).size, data.length)
    for (const c of data) {
      const help = (await cli([...c.path, '--help'], offline)).data.help
      assert.ok(help.includes('quackback ' + c.path.join(' ')), c.path.join(' '))
      for (const flag of [...c.flags, ...c.globalFlags])
        assert.ok(help.includes(flag.flag), c.path.join(' ') + ' ' + flag.flag)
      assert.ok(help.includes('Effect: ' + c.effect))
      if (c.scope) assert.ok(help.includes(c.scope))
    }
  })
  await check(
    'Every catalog entry has a discoverable offline guide with matching support',
    async () => {
      const { data } = await cli(['import', 'sources'], offline)
      assert.equal(data.length, 89)
      assert.equal(new Set(data.map((d) => d.id)).size, data.length)
      for (const source of data) {
        const entry = (await cli(['guide', 'import', source.id], offline)).data
        assert.equal(entry.id, source.id)
        assert.equal(entry.transfer, source.transfer)
        assert.equal(entry.support, source.support)
        assert.ok(entry.request)
        assert.ok(entry.check)
      }
    }
  )
  await check('Piped output defaults to a single JSON envelope even on error', async () => {
    const argsOnly = true
    const ok = await cli(['boards', 'list'], { argsOnly })
    assert.ok(ok.data.length)
    const fail = await cli(['posts', 'list', '--limit', '0'], { argsOnly, code: 2 })
    assert.equal(fail.error.code, 'invalid_usage')
  })
}
