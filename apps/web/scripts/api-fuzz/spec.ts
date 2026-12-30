#!/usr/bin/env bun
/**
 * Write the OpenAPI document the API fuzz run tests against: the published
 * spec without the operations in NOT_FUZZED.
 *
 *   bun apps/web/scripts/api-fuzz/spec.ts <output file>
 */
import { writeFileSync } from 'node:fs'
import { generateOpenAPISpec } from '@/lib/server/domains/api/openapi'
import '@/lib/server/domains/api/schemas'

/**
 * Operations the fuzz run leaves alone, as `<METHOD|*> <path pattern>`. They
 * change the workspace under the run (its settings, its people), revoke the
 * key the run signs in with, reach out to addresses the fuzzer invents, or
 * need a service the job does not start (object storage). The pattern is a
 * regular expression matched against the whole path.
 */
const NOT_FUZZED = [
  '* /setup',
  '* /settings(/.*)?',
  '* /webhooks(/.*)?',
  '* /status/monitors(/.*)?',
  'POST /status/(components|services)',
  'PATCH /status/(components|services)/\\{[a-zA-Z]+\\}',
  '* /files',
  'DELETE /me/key',
  'PATCH /(principals|members|users)/\\{principalId\\}',
  'DELETE /(principals|members|users)/\\{principalId\\}',
]

const output = process.argv[2]
if (!output) {
  process.stderr.write('usage: bun apps/web/scripts/api-fuzz/spec.ts <output file>\n')
  process.exit(2)
}

const rules = NOT_FUZZED.map((line) => {
  const [method, pattern] = line.split(' ')
  return { method: method.toLowerCase(), path: new RegExp(`^${pattern}$`) }
})

const spec = JSON.parse(JSON.stringify(generateOpenAPISpec())) as {
  paths: Record<string, Record<string, { responses: Record<string, unknown> }>>
}

let kept = 0
let left = 0
for (const [path, operations] of Object.entries(spec.paths)) {
  for (const method of Object.keys(operations)) {
    const skip = rules.some(
      (rule) => (rule.method === '*' || rule.method === method) && rule.path.test(path)
    )
    if (skip) {
      delete operations[method]
      left++
    } else {
      // The HTTP server answers a generated URL past its own size limit, before
      // the API sees the request.
      operations[method].responses['431'] = { description: 'Request header fields too large' }
      kept++
    }
  }
  if (Object.keys(operations).length === 0) delete spec.paths[path]
}

writeFileSync(output, JSON.stringify(spec))
process.stdout.write(`${kept} operations to fuzz, ${left} left out\n`)
process.exit(0)
