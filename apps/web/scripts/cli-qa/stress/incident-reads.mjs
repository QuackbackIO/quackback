// Database work behind a 1, 20 or 100 incident API page. Query statistics
// are optional and scoped to this one disposable database. Never reset them.
import assert from 'node:assert/strict'

export const incidentReads = {
  fixture: 'gatereadpaging',
  optIn: true,
  async run({ sql, phase, cli, get, r }) {
    phase('prepare 120 incidents with updates and components')
    const [info] = await sql`SELECT current_database() AS db,
      current_setting('shared_preload_libraries') AS libs`
    assert.match(info.db, /^qb_cli_test_[0-9a-f]{12}_gatereadpaging$/)
    const enabled = info.libs
      .split(',')
      .map((s) => s.trim())
      .includes('pg_stat_statements')
    if (enabled) await sql`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`
    await sql`INSERT INTO status_incidents(id,kind,title,status,created_at)
      SELECT gen_random_uuid(),'incident','Sample report '||i,'investigating',
        clock_timestamp() + i * interval '1 hour'
      FROM generate_series(1,120) i`
    await sql`INSERT INTO status_components(id,name,position)
      VALUES (gen_random_uuid(),'Alpha',7),(gen_random_uuid(),'Beta',4)`
    await sql`INSERT INTO status_incident_components(incident_id,component_id,component_status)
      SELECT s.id,c.id,'major_outage' FROM status_incidents s CROSS JOIN status_components c
      WHERE s.title LIKE 'Sample report %' AND c.name IN ('Alpha','Beta')`
    await sql`INSERT INTO status_incident_updates(id,incident_id,status,body,created_at)
      SELECT gen_random_uuid(),s.id,'investigating',s.title||' change '||n,
        s.created_at + n*interval '1 minute'
      FROM status_incidents s CROSS JOIN generate_series(1,2) n WHERE s.title LIKE 'Sample report %'`
    const countQueries = async () => {
      if (!enabled) return null
      const [row] = await sql`SELECT coalesce(sum(calls),0)::int AS statements
        FROM pg_stat_statements
        WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND query !~ 'pg_stat_statements' AND query ~* '^select'
        AND query ~ 'status_incident(s|_components|_updates)'`
      return row.statements
    }
    const observations = []
    for (const size of r.shuffle([1, 20, 100])) {
      const call = (client, metric) =>
        client === 'cli'
          ? cli(['incidents', 'list', '--limit', String(size)], { key: 'every', metric }).then(
              (reply) => reply.data
            )
          : get('status/incidents?limit=' + size, { key: 'every', metric })
      const validate = (data) => {
        assert.equal(data.length, size, 'page size')
        for (const [index, row] of data.entries()) {
          assert.equal(row.title, 'Sample report ' + (120 - index), 'incident order')
          assert.deepEqual(
            row.affectedComponents.map((c) => c.name),
            ['Beta', 'Alpha'],
            'service order'
          )
          assert.deepEqual(
            row.updates.map((u) => u.body),
            [row.title + ' change 1', row.title + ' change 2'],
            'update order'
          )
        }
      }
      phase('incident page ' + size)
      validate(await call('api', 'warmup/' + size + '/incidents/api'))
      const start = await countQueries()
      for (let i = 0; i < 4; i++) validate(await call('api', 'serial/' + size + '/incidents/api'))
      const end = await countQueries()
      validate(await call('cli', 'serial/' + size + '/incidents/cli'))
      const perRead = enabled ? (end - start) / 4 : null
      if (enabled)
        assert.ok(
          perRead >= 1 && perRead <= 4 && Number.isInteger(perRead),
          'at most four incident queries per page'
        )
      observations.push({ size, perRead, checkedRows: size * 6 })
    }
    return { observations }
  },
}
