import { object, sanitize, type Problem, type RecordData } from '../result'
import { assetPath } from './asset-uploads'
import { knownScope } from './hosting'
import { permissionNames } from './wire.generated'

export type KeySource = 'profile' | 'environment' | 'provided'
export const replaceHint =
  ' To change a saved key, run quackback auth login --replace --profile NAME --url ORIGIN'

function serverText(raw: unknown, key?: string) {
  if (typeof raw !== 'string') return
  // Include enough of the tail to redact a credential crossing the display limit.
  const text = raw.slice(0, 4096 + 300)
  const message = sanitize(key ? text.replaceAll(key, '[redacted]') : text)
    .replace(/\b[a-z][\w+.-]*:\/\/\S*@\S*/gi, '[redacted]')
    .replace(/(\b[a-z][\w+.-]*:\/\/[^\s?]*)\?\S*/gi, '$1')
    .replace(/Bearer\s+\S+|qb_[\w.-]+|[^\s@]+@[^\s@]+/gi, '[redacted]')
    .replace(
      /((?:secret|token|password|api[ _-]?key)[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1[redacted]'
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .replace(/[\ud800-\udbff]$/, '')
  return message || undefined
}

export function refusal(
  error: RecordData,
  body: unknown,
  status: number,
  path: string,
  headers: Headers,
  key?: string
): Problem['details'] {
  const safe = (raw: unknown) =>
    typeof raw === 'string' &&
    /^[a-zA-Z0-9_.-]{1,100}$/.test(raw) &&
    (!key || !raw.includes(key)) &&
    !/^qb_/i.test(raw)
      ? raw
      : undefined
  const flat = object(body) ? body : {}
  const sizeCode =
    status === 413 &&
    assetPath(path) &&
    typeof flat.error === 'string' &&
    flat.code === 'REQUEST_TOO_LARGE'
      ? flat.code
      : undefined
  const serverCode = safe(error.code ?? sizeCode)
  const requestId = safe(error.requestId ?? headers.get('x-request-id'))
  if (status < 400 || status >= 500) return { serverCode, requestId }

  const serverMessage = serverText(error.message ?? flat.message, key)
  const details = object(error.details) ? error.details : {}
  const raw = safe(details.reason)
  const reason = raw && /^[A-Z0-9_]{1,64}$/.test(raw) ? raw : undefined
  const record = details.record
  let scope = details.requiredScope
  let permission = details.requiredPermission
  // Older servers only named these grants in two fixed message formats.
  if (
    status === 403 &&
    !reason &&
    scope === undefined &&
    permission === undefined &&
    typeof error.message === 'string'
  ) {
    scope =
      /^This API key is missing the '([a-z_:]+)' scope(?: required by (?:'[a-z_.]+'|the '[a-z_.]+' event))?$/.exec(
        error.message
      )?.[1]
    permission = /^Requires the '([a-z_.]+)' permission$/.exec(error.message)?.[1]
  }
  return {
    serverCode,
    requestId,
    reason,
    ...(serverMessage ? { serverMessage, untrusted: true } : {}),
    record:
      typeof record === 'number' && Number.isSafeInteger(record) && record > 0 && record <= 500
        ? record
        : undefined,
    requiredScope: knownScope(scope) ? scope : undefined,
    requiredPermission: permissionNames.find((name) => name === permission),
  }
}

export function accessAdvice(
  {
    requiredScope: scope,
    requiredPermission: permission,
    reason,
    serverCode,
    serverMessage,
  }: Problem['details'],
  path: string,
  source: KeySource,
  profileFlag: string
) {
  const cause = reason ?? serverCode
  const checkKey =
    path === '/me' ? '' : `Run quackback auth status${profileFlag} to check the active key. `
  const checkAccess =
    checkKey + 'Ask a workspace administrator to check your key scopes and workspace role.'
  const checking = path === '/me' || path === '/me/permissions'
  let code = 'forbidden'
  let message = 'The workspace denied access.'
  let hint: string | undefined
  if (scope) {
    code = 'missing_scope'
    message = `This API key needs the ${scope} scope.`
    const select =
      source === 'environment'
        ? 'This command uses environment credentials. Set QUACKBACK_API_KEY to'
        : source === 'profile'
          ? 'Use --profile <name> to select'
          : 'Supply'
    hint = `${checkKey}${select} a key for the same workspace with ${scope}.`
    if (source === 'profile') hint += replaceHint
  }
  if (permission) {
    if (!scope) message = `The selected role needs the ${permission} permission.`
    const check = checking
      ? checkAccess
      : `Run quackback access check ${permission}${profileFlag} to check the role and key.`
    hint = hint ? hint + ' ' + check : check
  } else if (!scope && cause === 'MISSING_SCOPE') {
    code = 'missing_scope'
    message = 'The CLI could not confirm which scope this API key is missing.'
    hint = checkAccess
  } else if (!scope && cause === 'GRANT_CEILING') {
    message = 'Your role or key cannot grant this access.'
    hint = checking
      ? 'Ask a workspace administrator to check your role and key permissions.'
      : `Run quackback access permissions${profileFlag} to check your role and key permissions.`
    if (!checking && !reason) hint += ' To grant billing access, your key also needs write:billing.'
  } else if (!scope && !reason && (!serverMessage || serverMessage === 'Access denied')) {
    hint = checkAccess
  }
  return { code, message, hint }
}
