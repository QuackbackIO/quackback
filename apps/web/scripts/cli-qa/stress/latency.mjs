import assert from 'node:assert/strict'
import { random } from './generate.mjs'

// The first 14 base32 digits encode the UUIDv7 version, variant and fixed
// timestamp. Encode each row number independently of the API request.
function id(n) {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  let suffix = ''
  while (n > 0) {
    suffix = alphabet[n % 32] + suffix
    n = Math.floor(n / 32)
  }
  return 'post_0000000000e008' + suffix.padStart(12, '0')
}

export function benchmark(size) {
  return {
    fixture: 'opdocs',
    optIn: true,
    async run({ seed, phase, cli, get, sql, r }) {
      phase('prepare ' + size + ' synthetic rows')
      assert.equal(
        (await sql.unsafe('SELECT count(*)::int AS n FROM posts'))[0].n,
        0,
        'empty test database'
      )
      const [fixture] = await sql.unsafe(
        "SELECT (SELECT id FROM principal WHERE type='user' AND role='admin' LIMIT 1) AS principal,(SELECT id FROM boards WHERE slug='team') AS board,(SELECT id FROM post_statuses WHERE slug='open') AS status"
      )
      const salt = random(seed).int(1000)
      await sql.unsafe(
        'INSERT INTO posts (id,board_id,principal_id,status_id,title,content,vote_count,created_at) ' +
          "SELECT ('00000000-0000-7000-8000-'||lpad(to_hex(i),12,'0'))::uuid, $1::uuid, $2::uuid, $3::uuid, 'Record '||i, " +
          "CASE WHEN i%5=0 THEN 'Improve dahlia layout' ELSE 'Improve usability' END, " +
          "(i*13+$4::int)%41, TIMESTAMPTZ '2024-02-29 22:10:05+00' + ((i*7+$4::int)%29) * interval '1 microsecond' " +
          'FROM generate_series(1,$5::int) i',
        [fixture.board, fixture.principal, fixture.status, salt, size]
      )
      await sql.unsafe('ANALYZE posts')
      phase('build independent ordering')
      const input = Array.from({ length: size }, (_, i) => i + 1)
      const votes = (i) => (i * 13 + salt) % 41
      const time = (i) => (i * 7 + salt) % 29
      const newest = (a, b) => time(b) - time(a) || b - a
      const sorted = [...input].sort(newest)
      const ranked = [...input].sort((a, b) => votes(b) - votes(a) || newest(a, b))
      const deep = Math.floor(size * 0.72)
      const t = '2024-02-29T22:10:05.0000'
      const operations = [
        ['votes', { sort: 'votes' }, ranked],
        ['cursor', { sort: 'newest', cursor: id(sorted[deep - 1]) }, sorted.slice(deep)],
        [
          'search',
          { sort: 'oldest', search: 'dahlia' },
          sorted.filter((i) => i % 5 === 0).reverse(),
        ],
        [
          'range',
          { sort: 'newest', from: t + '07Z', to: t + '15Z' },
          sorted.filter((i) => time(i) >= 7 && time(i) <= 15),
        ],
      ]
      const limit = 20
      let verifiedRows = 0
      const shapes = operations.map(([name, params, order]) => {
        const expected = order
          .slice(0, limit)
          .map((i) => ({ id: id(i), title: 'Record ' + i, voteCount: votes(i) }))
        const args = Object.entries(params).flatMap(([k, v]) => ['--' + k, v])
        const query = Object.fromEntries(
          Object.entries(params).map(([k, v]) => [{ from: 'dateFrom', to: 'dateTo' }[k] ?? k, v])
        )
        const path =
          'posts?' +
          new URLSearchParams({
            ...query,
            limit: String(limit),
            ...(params.cursor ? { strictCursor: 'true' } : {}),
          })
        return async (client, stage) => {
          const metric = [stage, size, name, client].join('/')
          const data =
            client === 'cli'
              ? (
                  await cli(
                    [
                      'posts',
                      'list',
                      '--limit',
                      String(limit),
                      '--fields',
                      'id,title,voteCount',
                      ...args,
                    ],
                    { metric }
                  )
                ).data
              : await get(path, { metric })
          const actual = data.map(({ id, title, voteCount }) => ({ id, title, voteCount }))
          assert.deepEqual(actual, expected, 'independent ' + name + ' ordering')
          verifiedRows += expected.length
        }
      })
      for (let pass = 0; pass <= 8; pass++) {
        phase(pass === 0 ? 'warm up' : 'paired reads ' + pass)
        for (const read of r.shuffle(shapes))
          for (const client of r.shuffle(['api', 'cli'])) {
            await read(client, pass ? 'serial' : 'warmup')
          }
      }
      phase('four simultaneous reads')
      for (const client of ['api', 'cli'])
        await Promise.all(shapes.map((read) => read(client, 'parallel')))
      return { size, verifiedRows, warmup: 8, serialPairs: 32, parallel: 8 }
    },
  }
}
