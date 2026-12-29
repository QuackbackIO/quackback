import pkg from '../../package.json'
import { object, Problem } from '../result'
import type { IdentityResponse } from './wire.generated'

export type Api = Partial<NonNullable<IdentityResponse['api']>>

function version(value: unknown) {
  if (typeof value !== 'string' || value.length > 128) return
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+([\w.-]+))?$/.exec(
    value
  )
  if (!match || /_|\.\./.test(value)) return
  const pre = match[4]?.split('.') ?? []
  if (pre.some((part) => !part || /^0\d+$/.test(part)) || match[5]?.split('.').includes('')) return
  return { core: match.slice(1, 4), pre }
}

// SemVer compares numeric identifiers by value and other identifiers in ASCII order.
// Avoid rounding large numeric components through Number.
function newer(minimum: string) {
  const a = version(minimum)!
  const b = version(pkg.version)!
  const numeric = /^\d+$/
  for (const group of ['core', 'pre'] as const) {
    const left = a[group],
      right = b[group]
    if (!left.length || !right.length) return !left.length && !!right.length
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const x = left[i]!,
        y = right[i]!
      if (x === y) continue
      if (numeric.test(x) !== numeric.test(y)) return numeric.test(y)
      if (numeric.test(x) && x.length !== y.length) return x.length > y.length
      return x > y
    }
    if (left.length !== right.length) return left.length > right.length
  }
  return false
}

export function apiInfo(value: unknown): Api | undefined {
  if (!object(value)) return
  const { revision, appVersion, minCliVersion } = value
  return {
    revision:
      typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0
        ? revision
        : undefined,
    appVersion: typeof appVersion === 'string' && version(appVersion) ? appVersion : undefined,
    minCliVersion:
      typeof minCliVersion === 'string' && version(minCliVersion) ? minCliVersion : undefined,
  }
}

export function checkVersion(api?: Api) {
  if (api?.minCliVersion && newer(api.minCliVersion))
    throw new Problem(
      'cli_too_old',
      `This workspace needs CLI ${api.minCliVersion} or later. You have ${pkg.version}.`,
      1,
      { hint: 'Update the CLI the same way you installed it.' }
    )
}

// Compare reviewed templates, never use the server's paths to dispatch a request.
export function missingOperation(
  paths: Record<string, unknown>,
  operation: string,
  error: Problem
) {
  const template = (path: string) => path.replace(/\{[^/{}]+\}/g, '{}')
  const [method, path] = template(operation).split(' ')
  if (
    Object.entries(paths).some(
      ([name, item]) =>
        template(name) === path && object(item) && Object.hasOwn(item, method!.toLowerCase())
    )
  )
    return error
  const hint =
    operation === 'GET /me' || operation === 'GET /me/permissions'
      ? 'Update to a Quackback version newer than 0.18.0.'
      : 'Update to a Quackback build that includes this operation.'
  return new Problem(
    'server_too_old',
    'This server does not support ' + operation + '.',
    1,
    { ...error.details, hint },
    error.status
  )
}
