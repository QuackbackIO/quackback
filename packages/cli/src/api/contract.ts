import { isArea } from './settings-areas'
import manifest from './manifest.json'
import { queryParameters, responseFields } from './wire.generated'
import { Problem } from '../result'

export type Operation = keyof typeof manifest
type CommandRoute = { effect: string; command?: string; via?: string }

// Only suggest a list command that the bundled API supports without a parent ID.
export function listForDetail(route?: CommandRoute) {
  const name = route?.command ?? route?.via
  if (route?.effect !== 'read' || !name?.endsWith(' get')) return
  const list = name.slice(0, -3) + 'list'
  for (const [key, entry] of Object.entries<CommandRoute>(manifest)) {
    if (key.startsWith('GET ') && !key.includes('{') && (entry.command ?? entry.via) === list)
      return list
  }
  return undefined
}

const routes = (Object.keys(manifest) as Operation[])
  .map((key) => {
    const [method, path] = key.split(' ')
    return { key, method, parts: path!.split('/'), variables: path!.split('{').length - 1 }
  })
  .sort((a, b) => a.variables - b.variables)

// Only checked-in methods and path templates can receive credentials.
// A live server spec is never used to extend this policy.
export function operation(method: string, path: string) {
  const actual = path.split('/')
  const match = routes.find(
    (r) =>
      r.method === method &&
      r.parts.length === actual.length &&
      r.parts.every((part, i) =>
        part === '{purposeId}'
          ? /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/.test(actual[i]!)
          : part.startsWith('{')
            ? /^[A-Za-z0-9_-]+$/.test(actual[i]!)
            : part === actual[i]
      )
  )
  if (!match)
    throw new Problem('unsupported_operation', 'The requested route has no reviewed API operation.')
  return match.key
}

export function checkOperation(
  method: string,
  path: string,
  query: Record<string, string> | undefined,
  preview = false
) {
  const key = operation(method, path)
  const params: readonly string[] = queryParameters[key]
  if (Object.keys(query ?? {}).some((name) => !params.includes(name)))
    throw new Problem('unsupported_operation', 'Unexpected query parameter for this API operation.')
  if (
    preview &&
    !(
      key === 'PATCH /settings/{area}' &&
      isArea(path.slice('/settings/'.length)) &&
      query?.dry_run === 'true'
    )
  )
    throw new Problem('unsupported_operation', 'This operation has no approved preview mode.')
  return manifest[key]
}

export function checkRead(path: string, fields: string[], scope: string, pagination: string) {
  const key = operation('GET', path)
  const policy = manifest[key]
  const known: readonly string[] = responseFields[key]
  if (
    policy.effect !== 'read' ||
    policy.scope !== scope ||
    policy.pagination !== pagination ||
    fields.some((field) => !known.includes(field))
  )
    throw new Problem('contract_mismatch', 'This command differs from the bundled API contract.')
}
