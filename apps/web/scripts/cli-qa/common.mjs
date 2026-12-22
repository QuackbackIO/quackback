import assert from 'node:assert/strict'

export const unique = (rows) => new Set(rows.map((row) => row.id)).size

export function importPlan(input, map, out) {
  return ['import', 'plan', input, '--map', map, '--out', out]
}

export async function checkWriteRoute(sql, path, role) {
  const rows = await sql`
    select metadata from audit_log
    where event_type = 'api.write' and event_outcome = 'success'
      and rtrim(metadata->>'route', '/') = ${path}
  `
  assert.ok(rows.length, 'Missing audit trail for ' + path)
  for (const { metadata } of rows) {
    assert.deepEqual(metadata, {
      ...(role ? { actorRoleName: role } : {}),
      method: 'POST',
      route: path,
      status: metadata.status,
    })
    assert.ok(metadata.status >= 200 && metadata.status < 300)
  }
}

export function uuid(id) {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  let n = 0n
  for (const digit of id.slice(-26)) {
    const value = alphabet.indexOf(digit)
    assert.notEqual(value, -1)
    n = n * 32n + BigInt(value)
  }
  return n.toString(16).padStart(32, '0')
}
