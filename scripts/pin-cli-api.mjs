// Run only during development. Accept a trusted, locally downloaded release
// artifact or the equivalent document from this checkout. No runtime fetching.
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { format, resolveConfig } from 'prettier'

const source = process.argv[2]
if (!source) throw Error('Supply a release openapi.json or use --workspace under Bun.')
const spec =
  source === '--workspace' ? await localSpec() : JSON.parse(await readFile(source, 'utf8'))
async function localSpec() {
  const { generateOpenAPISpec } = await import('../apps/web/src/lib/server/domains/api/openapi.ts')
  await import('../apps/web/src/lib/server/domains/api/schemas/index.ts')
  return generateOpenAPISpec()
}
const manifest = JSON.parse(
  await readFile(new URL('../packages/cli/src/api/manifest.json', import.meta.url), 'utf8')
)

function dereference(schema) {
  if (!schema?.$ref) return schema
  if (!schema.$ref.startsWith('#/components/schemas/'))
    throw Error('Expected a local schema reference')
  return spec.components.schemas[schema.$ref.split('/').at(-1)]
}

// This deliberately projects only the JSON structures the CLI consumes.
// Runtime validation is separate. Unknown schema constructs must be reviewed.
function typeOf(raw, depth = 0) {
  if (depth > 32) throw Error('Unexpected recursion in API contract')
  const schema = dereference(raw)
  const nested = (item) => typeOf(item, depth + 1)
  if (!schema || schema === true) return 'unknown'
  if (Object.hasOwn(schema, 'const')) return JSON.stringify(schema.const)
  if (schema.enum) return schema.enum.map((x) => JSON.stringify(x)).join('|')
  if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).map(nested).join('|')
  if (Array.isArray(schema.type))
    return schema.type.map((type) => nested({ ...schema, type })).join('|')
  if (schema.type === 'object') {
    if (!schema.properties) return 'Record<string,' + nested(schema.additionalProperties) + '>'
    return (
      '{' +
      Object.entries(schema.properties)
        .map(
          ([key, field]) =>
            JSON.stringify(key) + (schema.required?.includes(key) ? '' : '?') + ':' + nested(field)
        )
        .join(';') +
      '}'
    )
  }
  if (schema.type === 'array') return 'Array<' + nested(schema.items) + '>'
  if (['string', 'number', 'boolean', 'null'].includes(schema.type)) return schema.type
  if (schema.type === 'integer') return 'number'
  if (!schema.type && !schema.allOf && !schema.not) return 'unknown'
  throw Error('Unsupported schema type ' + schema.type)
}

// A pre-reviewed manifest determines which paths may receive a credential.
// Pin input constraints and result keys for local discovery and validation.
// Inline references for simple flags, preserve back-edges as local JSON
// Schema definitions. The executable never looks up remote references.
function published(schema) {
  const definitions = Object.create(null)
  const recursive = new Set()
  function inline(node, stack, depth) {
    if (depth > 100) throw Error('Unexpected schema depth')
    const next = (item) => inline(item, stack, depth + 1)
    if (Array.isArray(node)) return node.map(next)
    if (node === null || typeof node !== 'object') return node
    if (node.$ref) {
      const target = dereference(node)
      if (target === undefined) throw Error('Unknown schema ' + node.$ref)
      const name = node.$ref.split('/').at(-1)
      if (stack.includes(name)) {
        recursive.add(name)
        return { $ref: '#/$defs/' + name }
      }
      const expanded = inline(target, [...stack, name], depth + 1)
      if (recursive.has(name)) definitions[name] = expanded
      return expanded
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, next(value)]))
  }
  const result = inline(schema, [], 0)
  return recursive.size ? { ...result, $defs: definitions } : result
}
// Setup has a different issuer and a one-time response. It must never
// accept ordinary API credentials or be part of the raw API command set.
const setup = spec.paths['/setup']?.post
const setupRequest = dereference(setup?.requestBody?.content?.['application/json']?.schema)
const setupResponse = dereference(setup?.responses?.['201']?.content?.['application/json']?.schema)
if (
  JSON.stringify(setup?.security) !== JSON.stringify([{ setupToken: [] }]) ||
  setupRequest?.required?.slice().sort().join(',') !== 'adminEmail,adminName,workspaceName' ||
  !setupResponse?.properties?.data?.properties?.apiKey?.properties?.key ||
  manifest['POST /setup']
)
  throw Error('Review the separate setup-token contract.')
const catalog = {}
const params = {},
  fields = {}
const declarations = []
for (const [key, policy] of Object.entries(manifest)) {
  const [method, path] = key.split(' ')
  const op = spec.paths[path]?.[method.toLowerCase()]
  if (
    !op ||
    !(op.security ?? spec.security)?.every((item) => Object.hasOwn(item, 'bearerAuth')) ||
    !(op.security ?? spec.security)?.length
  )
    throw Error('Missing API-key operation ' + key)
  const request = op.requestBody?.content?.['application/json']?.schema
  const codes = Object.keys(op.responses).filter((k) => /^2\d\d$/.test(k))
  if (
    !codes.length ||
    codes.some((c) => !['200', '201', '204'].includes(c)) ||
    (codes.includes('204') && codes.length !== 1)
  )
    throw Error('Review expected success codes for ' + key)
  const success = Number(codes[0])
  const data = dereference(
    dereference(op.responses[success]?.content?.['application/json']?.schema)?.properties?.data
  )
  if (
    codes
      .slice(1)
      .some(
        (code) =>
          JSON.stringify(
            dereference(
              dereference(op.responses[code]?.content?.['application/json']?.schema)?.properties
                ?.data
            )
          ) !== JSON.stringify(data)
      )
  )
    throw Error('Review alternate response for ' + key)
  const download = !!op.responses[success]?.content?.['application/zip']?.schema
  if (
    download !== (policy.download === 'application/zip') ||
    (download && (method !== 'GET' || !policy.dedicated || data))
  )
    throw Error('Review download contract for ' + key)
  if (!data && !download && success !== 204)
    throw Error('Expected a JSON success envelope for ' + key)
  const binary = op.requestBody?.content?.['application/octet-stream']?.schema
  if (!!binary !== !!policy.binary || (op.requestBody && !binary && !request))
    throw Error('Review request format for ' + key)
  if (method === 'GET' ? policy.effect !== 'read' : policy.effect === 'read')
    throw Error('Review effects for ' + key)
  const parameters = (op.parameters ?? []).map(
    ({ name, required, schema, description, in: location }) => ({
      name,
      in: location,
      ...(required ? { required: true } : {}),
      schema: published(schema),
      description,
    })
  )
  if (!op.summary || (!policy.command && !policy.alias && !policy.dedicated && !policy.via))
    throw Error('Review CLI command for ' + key)
  catalog[key] = {
    summary: op.summary,
    description: op.description ?? '',
    parameters,
    body: published(request ?? binary),
    success: codes.map(Number),
    result: download
      ? 'archive'
      : success === 204
        ? 'empty'
        : data?.type === 'array'
          ? 'array'
          : 'object',
    ...(op.deprecated ? { deprecated: true } : {}),
  }
  const query = (op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name)
  if (policy.pagination === 'cursor' && catalog[key].result !== 'array')
    throw Error('Cursor pages require an array response for ' + key)
  if (
    (policy.pagination === 'cursor') !==
    query.includes(key === 'GET /tickets/{ticketId}/messages' ? 'before' : 'cursor')
  )
    throw Error('Review cursor support for ' + key)
  params[key] = query
  const row = dereference(data?.items ?? data)
  fields[key] = Object.keys(row?.properties ?? {})
  if ((policy.pagination === 'offset') !== query.includes('offset'))
    throw Error('Review offset support for ' + key)
  if (
    policy.pagination === 'offset' &&
    (key !== 'GET /roadmaps/{roadmapId}/posts' ||
      catalog[key].result !== 'object' ||
      !query.includes('limit') ||
      !['items', 'total', 'hasMore'].every((field) => fields[key].includes(field)))
  )
    throw Error('Review roadmap page shape for ' + key)
  if (success !== 204 && !download && !policy.emptyObject && !fields[key].length)
    throw Error('No result fields for ' + key)
  // Deep wire types for identity and staged writes. Read commands select
  // only declared top-level fields from untrusted records.
  if (path === '/me') declarations.push('export type IdentityResponse=' + typeOf(data))
  if (key === 'POST /billing/reviews') {
    declarations.push('export type BillingRequest=' + typeOf(request))
    declarations.push('export type BillingReview=' + typeOf(data))
  }
  if (key === 'POST /imports/plans') {
    declarations.push('export type ImportPlanInput=' + typeOf(request))
    declarations.push('export type ImportReview=' + typeOf(data))
  }
  if (key === 'POST /imports/websites') {
    declarations.push('export type WebsiteRequest=' + typeOf(request))
    declarations.push('export type WebsiteDiscovery=' + typeOf(data.properties.discovery))
  }
  if (key === 'POST /changelog/releases')
    declarations.push('export type ReleaseInput=' + typeOf(request))
  if (key === 'POST /imports/runs') declarations.push('export type ApplyInput=' + typeOf(request))
}
const output = fileURLToPath(new URL('../packages/cli/src/api/wire.generated.ts', import.meta.url))
const header =
  '// Generated by scripts/pin-cli-api.mjs from the reviewed subset of OpenAPI ' +
  spec.info.version +
  '.\n// Update the manifest and rerun the generator after reviewing a release.\n'
const text =
  header +
  'export const permissionNames=' +
  JSON.stringify(
    [
      ...new Set(
        Object.values(manifest).flatMap(
          (p) => (p.permission ?? '').match(/\b[a-z_]+(?:\.[a-z_]+)+\b/g) ?? []
        )
      ),
    ].sort()
  ) +
  ' as const\n' +
  'export const queryParameters=' +
  JSON.stringify(params) +
  ' as const\nexport const responseFields=' +
  JSON.stringify(fields) +
  ' as const\n' +
  declarations.join('\n')
const generated = await format(text, { ...(await resolveConfig(output)), filepath: output })
const catalogPath = output.replace('wire.generated.ts', 'catalog.generated.json')
const catalogText = JSON.stringify(catalog, null, 2) + '\n'
for (const [file, content] of [
  [output, generated],
  [catalogPath, catalogText],
]) {
  if (process.argv.includes('--check')) {
    if (content !== (await readFile(file, 'utf8')))
      throw Error('CLI contract differs from the selected API. Review changes before regenerating.')
  } else await writeFile(file, content)
}
console.log('Checked ' + Object.keys(manifest).length + ' API operations.')
