import { setTimeout as delay } from 'node:timers/promises'
import { profileArgument } from '../selection'
import { permissionNames } from './wire.generated'
import { checkOperation, listForDetail } from './contract'
import { planLimitProblem } from './plan-limit'
import { assetPath } from './asset-uploads'
import pkg from '../../package.json'
import { object, Problem, usage, type RecordData } from '../result'

export type Store = 'keyring' | 'file'
export interface Credentials {
  store?: Store
  origin: string
  key: string
  profile?: string
  workspaceId?: string
}

export function originOf(value: string) {
  function invalid(): never {
    usage(
      'Use an HTTPS workspace origin without a path, credentials, query or fragment. HTTP is allowed only on localhost, 127.0.0.1 and [::1].'
    )
  }
  if (!/^https?:\/\/[^/?#\\@\s]+\/?$/i.test(value)) invalid()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return invalid()
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !loopback) invalid()
  return url.origin
}

export function tokenOf(token: string) {
  if (!/^[\x21-\x7e]{1,4096}$/.test(token))
    usage('The API key is empty, too long or contains whitespace or non-printable characters.')
  return token
}

export interface Reply {
  data: unknown
  meta?: RecordData
  etag?: string
}
interface Request {
  method?: 'GET' | 'PATCH' | 'POST' | 'PUT' | 'DELETE'
  query?: Record<string, string>
  body?: unknown
  revision?: string
  validation?: { method: string; template: string; labels: ReadonlyMap<string, string> }
  // True only when the operation is guaranteed to have no persistent effects.
  preview?: boolean
  deadline?: number
}

const maxSize = 16 * 1024 * 1024
export const protocolError = () =>
  new Problem('invalid_response', 'The server did not return the expected Quackback API response.')
const previewUnknown = (details: Problem['details'] = {}) =>
  new Problem(
    'preview_unconfirmed',
    'The server did not confirm the preview. No records were applied. An encrypted preview may be available for up to 24 hours.',
    1,
    {
      ...details,
      retryable: true,
      hint: 'Review the inputs and start a new plan when the workspace is available.',
    }
  )
const checkPostUpdate = (profileFlag: string) =>
  `Check the workspace URL and post ID. Set POST_ID to that ID. Run quackback posts get "$POST_ID"${profileFlag} in the same workspace and compare the saved post with your change. If you included a comment, run quackback comments list "$POST_ID"${profileFlag} too. If unsure, ask a workspace administrator to check. Do not retry until you confirm the update failed.`
const checkStatusBatch = (profileFlag: string) =>
  `Check the status and comments on every requested post in the same workspace. For each ID, run quackback posts get "$POST_ID"${profileFlag} and quackback comments list "$POST_ID"${profileFlag} to check the result. Do not repeat the batch. Retry a post only if you can confirm its change was not saved.`

export function uncertain(path?: string, method?: Request['method'], profileFlag = '') {
  const creatingPost = path === '/posts' && method === 'POST'
  const updatingPost = method === 'PATCH' && /^\/posts\/[^/]+$/.test(path ?? '')
  return new Problem(
    'outcome_unknown',
    creatingPost
      ? 'The server may have saved your post. Do not submit it again yet.'
      : 'The server may have saved your change. Do not repeat the command yet.',
    12,
    {
      retryable: false,
      hint: creatingPost
        ? `Check the board in the same workspace. Run quackback posts list${profileFlag} with the same profile or environment settings. An empty list does not prove the save failed. If you cannot find the post, ask a workspace administrator to check. Submit again only if you confirm the post was not saved.`
        : updatingPost
          ? checkPostUpdate(profileFlag)
          : path === '/posts/bulk-status' && method === 'POST'
            ? checkStatusBatch(profileFlag)
            : 'Check the result in the selected workspace. Retry only if you or an administrator can confirm the change was not saved.',
    }
  )
}
const timeout = () =>
  new Problem('timeout', 'The workspace did not respond within the time limit.', 1, {
    retryable: true,
  })

// A stale pooled socket or broken response stream can interrupt a GET
// before any result reaches the caller. Never retry a TLS, redirect or
// validation failure, or a request that could have staged or written data.
function interruptedRead(error: unknown, response?: Response) {
  const cause = error instanceof Error ? error.cause : undefined
  // Undici reports a truncated, fixed-length response on Connection: close
  // separately from a dropped pooled socket. Only retry successful reads.
  if (response?.ok && object(cause) && cause.code === 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH') {
    return true
  }
  return (
    object(cause) &&
    typeof cause.code === 'string' &&
    ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'EAI_AGAIN'].includes(
      cause.code
    )
  )
}

async function bodyOf(response: Response, signal?: AbortSignal): Promise<unknown> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal?.addEventListener('abort', cancel)
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxSize)
        throw new Problem(
          'response_too_large',
          'API response exceeded 16 MiB. Try a smaller page size.',
          11
        )
      parts.push(value)
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
  }
  // A proxy may have sent complete error details without closing the stream.
  try {
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(parts)))
  } catch {
    return null
  }
}

// Hints are local strings. Never copy error messages, causes or offending
// customer fields from an upstream service into terminal diagnostics.
type Hint = string | ((profileFlag: string) => string)

function forWorkspace(hint: Hint, profileFlag: string) {
  return typeof hint === 'string' ? hint : hint(profileFlag)
}

const importHints: Record<string, Hint> = {
  IMPORT_BOARD_NOT_FOUND: (profileFlag) =>
    `Run quackback boards list${profileFlag} to choose an existing board ID.`,
  IMPORT_CATEGORY_NOT_FOUND: (profileFlag) =>
    `Run quackback categories list${profileFlag} to choose a Help Center category ID.`,
  IMPORT_WEBSITE:
    'Choose a public HTTPS documentation path without credentials, query parameters or a custom port.',
  IMPORT_WEBSITE_READER:
    'Website discovery could not finish. Select a smaller path or a local export.',
  IMPORT_AUTHOR: (profileFlag) =>
    `Use quackback members list${profileFlag} to choose an active human teammate.`,
  IMPORT_STATUS: (profileFlag) =>
    `Use quackback statuses list${profileFlag} to map the source status to a current slug or name.`,
  IMPORT_TAG: (profileFlag) =>
    `Use quackback tags list${profileFlag} to choose existing tags. Remove duplicates.`,
  IMPORT_VISIBILITY: (profileFlag) =>
    `The board audience differs from the mapping. Use quackback boards list${profileFlag} to review access.`,
  IMPORT_QUOTA: 'These posts exceed the workspace post limit. Choose a smaller selection.',
  IMPORT_NOT_FOUND: 'Check the selected key, feature availability, review expiry and run ID.',
  IMPORT_SOURCE_CHANGED:
    'A previously imported item changed. Check for a reused source ID or article path across batches. Compare both copies before continuing.',
  IMPORT_TARGET_CHANGED: (profileFlag) =>
    `An imported item changed or is missing. Run quackback import verify${profileFlag} with the earlier run ID. Check the item in the workspace before you retry.`,
  IMPORT_DUPLICATE: 'Choose unique source IDs within this export.',
  IMPORT_LOCALE: 'Select articles in the main workspace language.',
  IMPORT_LINK:
    'Check that each internal link points to a selected article and a heading that survives conversion.',
  IMPORT_CODE:
    'A code block changed during conversion. Move it outside its list or quote and inspect the source again.',
  IMPORT_ASSET: 'Article images require a separate transfer.',
  IMPORT_SLUG: 'An existing article uses the proposed slug. Review both articles.',
  IMPORT_ORDER: 'This category has no available article positions.',
  INVALID_IMPORT_ROW: 'Check the title, author, post length, date and vote total.',
  BOARD_READ_ONLY: 'Select a board that accepts new posts.',
}

// Explain safe, fixed machine codes. Raw error messages may echo a
// credential, a provider response or a private customer's identity.
const managementErrors: Record<string, [string, Hint]> = {
  INVITE_HELD: [
    'This portal invitation is held.',
    'Do not resend it. Quackback sends it automatically if the daily limit allows before it expires.',
  ],
  INVITE_EXPIRED: [
    'This portal invitation has expired.',
    'Cancel it only if its status is still held or pending. Send a new invitation only if the person still needs access.',
  ],
  STALE_LIMITS: [
    'The plan, selection or available records have changed.',
    'Read the limits again and use the latest revision for this choice.',
  ],
  LIMIT_INACTIVE: ['The workspace is within this limit.', 'No selection is needed.'],
  LIMIT_TOO_MANY: [
    'The selection exceeds this limit.',
    'Check the cap and include guaranteed seats in your count.',
  ],
  LIMIT_UNKNOWN: [
    'The selection includes an ineligible record.',
    'Choose IDs from the current list of candidates.',
  ],
  LIMIT_READ_ONLY: ['This board is read-only.', 'Choose a candidate that can receive feedback.'],
  STALE_REVIEW: [
    'The settings have changed since your review.',
    'Read the current settings, compare your changes and submit the new revision.',
  ],
  SUPPORT_DISABLED: [
    'Support inbox is disabled.',
    (profileFlag) =>
      `Use quackback settings plan modules${profileFlag} to review enabling supportInbox. This can also open Support in the portal.`,
  ],
  VERIFIED_SENDER_REQUIRED: [
    'The sender has no verified email.',
    'Verify the email on the personal account before sending instructions.',
  ],
  INVALID_OWNER: [
    'The post owner must be an active teammate.',
    (profileFlag) => `Run quackback posts owners${profileFlag} to choose an ID.`,
  ],
  NOT_A_VOTER: [
    'This person has no vote on the post.',
    'Check the voter list, including votes from merged sources.',
  ],
  INVALID_MERGE: ['A post cannot be merged into itself.', 'Choose a different post for --into.'],
  INVALID_MERGE_TARGET: [
    'One of these posts already has a merge.',
    'Choose the surviving post. A duplicate with its own merged posts must be unmerged first.',
  ],
  INVALID_WATCHER: [
    'This person cannot be added as a watcher.',
    'Choose an active teammate who can already view this ticket.',
  ],
  NOT_WATCHING: [
    'You are not watching this ticket.',
    (profileFlag) => `Run quackback tickets watch${profileFlag} with this ticket ID first.`,
  ],
  TRANSCRIPT_TOO_LARGE: [
    'The thread is too large for a single file.',
    'Read messages in pages and continue with the last cursor.',
  ],
  ASSET_FILE_TYPE: [
    'The file contents or extension are unsupported for this asset.',
    'For images, use PNG, JPG, JPEG, GIF, WebP, AVIF or ICO. Only header logos accept SVG. For fonts, use WOFF2, WOFF, TTF or OTF.',
  ],
  SVG_NOT_SAFE: ['This logo could not be sanitized.', 'Use a simpler SVG or a PNG file.'],
  WEBHOOK_CHANGED: [
    'The webhook changed.',
    (profileFlag) =>
      `Use quackback webhooks get${profileFlag} to review the URL and event subscriptions again.`,
  ],
  INTEGRATION_RECONNECTED: [
    'The installation changed.',
    (profileFlag) =>
      `Refresh the connection with quackback integrations get${profileFlag} before applying changes.`,
  ],
  SYNC_INVALID_MAPPING: [
    'A status mapping is invalid.',
    (profileFlag) =>
      `Use active workspace status IDs and valid external status names. Run quackback integrations status-sync${profileFlag} to check the mapping.`,
  ],
  SYNC_USE_BOARD_RULES: [
    'Board rules manage these post statuses.',
    'Edit post status mappings in the dashboard board rules. Ticket mappings can be updated separately.',
  ],
  SYNC_ALREADY_ENABLED: [
    'Status sync is already on.',
    (profileFlag) =>
      `Use quackback integrations status-sync${profileFlag} to review the active configuration.`,
  ],
  STATUS_SYNC_WEBHOOK_EXISTS: [
    'A status sync webhook already exists.',
    'Check the webhook with the provider before trying again.',
  ],
  INTEGRATION_TARGET_REQUIRED: [
    'This integration needs a destination.',
    (profileFlag) =>
      `Use quackback integrations set-destination${profileFlag} to choose a destination.`,
  ],
  INTEGRATION_NOT_ACTIVE: [
    'This connection is inactive.',
    (profileFlag) =>
      `Review the connection with quackback integrations get${profileFlag} before resuming it.`,
  ],
  INTEGRATION_RECONNECT_REQUIRED: [
    'The connection needs to be renewed.',
    'Reconnect the provider before enabling status sync.',
  ],
  SYNC_CHANGED: [
    'This sync changed.',
    'Refresh the installation or sync history before continuing.',
  ],
  LAST_SIGN_IN_METHOD: [
    'The change would remove the last working sign-in method.',
    (profileFlag) =>
      `Run quackback identity methods${profileFlag} to check the sign-in methods. Enable and test another method first.`,
  ],
  RECOVERY_CODES_REQUIRED: [
    'Active recovery codes are required.',
    'Set up recovery in the dashboard before enforcing sign-in.',
  ],
  SSO_TEST_REQUIRED: [
    'This provider needs a successful test sign-in.',
    'Test the current connection in a browser before turning on enforcement.',
  ],
  MAPPING_CONFLICT: [
    'The claim mapping has changed.',
    'Read the provider again and compare expectedClaimMapping before retrying.',
  ],
  MAPPING_IDENTIFIER_ACK_REQUIRED: [
    'The identifier mapping would change.',
    'Review account linking before setting acknowledgeIdentifierChange to true.',
  ],
  MAPPING_ADMIN_ACK_REQUIRED: [
    'The mapping grants an administrative role.',
    'Review all rules before setting acknowledgeAdminRules to true.',
  ],
  MAPPING_UNSUPPORTED_STRIPPED: [
    'This update would discard stored mapping data.',
    (profileFlag) => `Use quackback identity mapping${profileFlag} to edit individual fields.`,
  ],
  PROVIDER_HAS_ACCOUNTS: [
    'Accounts still use this provider.',
    'Migrate linked identities before removing the provider.',
  ],
  PROVIDER_CHANGED: [
    'The provider ID does not match this registration.',
    (profileFlag) => `Run quackback identity providers${profileFlag} to confirm both values.`,
  ],
  INVALID_IDP_CONFIG: [
    'Check the identity provider configuration.',
    'Use a discovery URL or supply both authorization and token URLs.',
  ],
  VERIFY_RATE_LIMITED: [
    'This domain was just checked.',
    'Wait at least ten seconds before verifying it again.',
  ],
}

type KeySource = 'profile' | 'environment' | 'provided'

function serverError(
  status: number,
  body: unknown,
  headers: Headers,
  path: string,
  method: string,
  source: KeySource,
  profileFlag: string,
  hasContent: boolean,
  key?: string,
  policy?: ReturnType<typeof checkOperation>,
  validation?: Request['validation']
) {
  const error = object(body) && object(body.error) ? body.error : {}
  const safe = (raw: unknown) =>
    typeof raw === 'string' &&
    /^[a-zA-Z0-9_.-]{1,100}$/.test(raw) &&
    (!key || !raw.includes(key)) &&
    !/^qb_/i.test(raw)
      ? raw
      : undefined
  // The request size check can reject an upload before the route builds its error envelope.
  const sizeCode =
    status === 413 &&
    assetPath(path) &&
    object(body) &&
    typeof body.error === 'string' &&
    body.code === 'REQUEST_TOO_LARGE'
      ? body.code
      : undefined
  const serverCode = safe(error.code ?? sizeCode)
  const replaceHint =
    ' To change a saved key, run quackback auth login --replace --profile NAME --url ORIGIN'
  const retryAfterSeconds = status === 429 ? retryDelay(headers) : undefined
  const requestId = safe(error.requestId ?? headers.get('x-request-id'))
  if (status === 402) {
    const problem = planLimitProblem(body, requestId, profileFlag, path, method)
    if (problem) return problem
  }
  const record =
    object(error.details) &&
    typeof error.details.record === 'number' &&
    Number.isSafeInteger(error.details.record) &&
    error.details.record > 0 &&
    error.details.record <= 500
      ? error.details.record
      : undefined
  const missingScope =
    typeof error.message === 'string'
      ? /^This API key is missing the '((?:read|write):(?:feedback|article|chat|settings|billing|access|exports|account)|write:changelog)' scope(?: required by (?:'[a-z_.]+'|the '[a-z_.]+' event))?$/.exec(
          error.message
        )?.[1]
      : undefined
  const importHint =
    serverCode && Object.hasOwn(importHints, serverCode) ? importHints[serverCode] : undefined
  let hint: string | undefined
  let code = 'request_failed',
    message = 'The server rejected the request.',
    exit = 1
  if (status === 400 && serverCode === 'INVALID_CURSOR') {
    code = 'invalid_cursor'
    message = 'This cursor no longer points to an available record.'
    hint =
      'Restart without --cursor or --before. For API commands, remove cursor or before from --query. Replace earlier pages. Keep the same workspace, filters and sort.'
  } else if (path === '/openapi/json' && (status === 401 || status === 403)) {
    code = 'public_api_unavailable'
    message = 'The server denied access to the public API description. This check sends no API key.'
    hint = 'Check the workspace URL. Ask the operator to check access to /api/v1/openapi/json.'
  } else if (status === 401) {
    code = 'invalid_credentials'
    message = 'The workspace rejected the API key.'
    if (source === 'environment') {
      hint =
        'Check both QUACKBACK_API_KEY and QUACKBACK_URL. Use a key issued for the workspace at that URL.'
      if (path !== '/me') hint += ' Then run quackback auth status to verify the connection.'
    } else if (source === 'profile') {
      hint =
        'Run quackback auth list to check the saved workspace. Choose the correct profile with --profile.' +
        replaceHint
    } else {
      hint = 'Check the workspace URL and the key you supplied. Use a key from that workspace.'
    }
    exit = 4
  } else if (status === 403) {
    code = missingScope || serverCode?.includes('SCOPE') ? 'missing_scope' : 'forbidden'
    message = 'The workspace denied access.'
    const checkKey =
      path === '/me' ? '' : `Run quackback auth status${profileFlag} to check the active key.`
    const checkAccess =
      (checkKey ? checkKey + ' ' : '') +
      'Ask a workspace administrator to check your key scopes and workspace role.'
    if (missingScope) {
      message = `This API key needs the ${missingScope} scope.`
      if (source === 'environment')
        hint = `This command uses environment credentials. Set QUACKBACK_API_KEY to a key for the same workspace with ${missingScope}.`
      else if (source === 'profile')
        hint = `Use --profile <name> to select a key for the same workspace with ${missingScope}.`
      else hint = `Supply a key for the same workspace with ${missingScope}.`
      if (checkKey) hint = checkKey + ' ' + hint
      if (source === 'profile') hint += replaceHint
    } else if (code === 'missing_scope') {
      message = 'The CLI could not confirm which scope this API key is missing.'
      hint = checkAccess
    } else {
      const permission = permissionNames.find(
        (name) => error.message === `Requires the '${name}' permission`
      )
      if (permission) {
        message = `The selected role needs the ${permission} permission.`
        hint =
          path === '/me' || path === '/me/permissions'
            ? checkAccess
            : `Run quackback access check ${permission}${profileFlag} to check the role and key.`
      } else hint = checkAccess
    }
  } else if (serverCode === 'EXPORT_ACTIVE') {
    code = 'export_active'
    message = 'A workspace export is already running.'
    hint = `Run quackback exports list${profileFlag} to check its status.`
  } else if (serverCode === 'EXPORT_EXPIRED') {
    code = 'export_expired'
    message = 'This archive has expired. Start a new workspace export.'
  } else if (status === 404 && policy && 'command' in policy && policy.command === 'posts update') {
    code = 'not_found'
    message = 'The workspace returned HTTP 404. The CLI could not confirm the post update.'
    hint = checkPostUpdate(profileFlag)
  } else if (status === 404) {
    code = 'not_found'
    message = 'The resource is unavailable, hidden or unsupported on this instance.'
    const list = listForDetail(policy)
    if (list)
      hint = `Run quackback ${list}${profileFlag} in the same workspace to check the ID and your access.`
    else if (path === '/posts' && policy?.effect === 'write')
      hint = `Run quackback boards list${profileFlag} in the same workspace. Check the board ID, any other IDs you supplied and your access.`
    else if (path === '/openapi/json')
      hint = 'Check the workspace URL. Ask the operator to check access to /api/v1/openapi/json.'
    else {
      const check =
        policy?.effect === 'write'
          ? 'Check the workspace URL, any IDs you supplied and your access.'
          : 'Check the workspace URL and your access.'
      hint = check + ` Run quackback doctor${profileFlag} to check API compatibility.`
    }
    if (policy?.effect === 'write') hint += ' Check the workspace for changes before trying again.'
  } else if (status === 406) {
    // A server without this route may offer only its HTML fallback. A proxy
    // can also reject the requested format, so avoid inferring an access denial.
    code = 'unsupported_response'
    message = 'The workspace could not return the requested response format (HTTP 406).'
    hint =
      path === '/openapi/json'
        ? 'Check the workspace URL and whether the server and proxy support JSON API responses.'
        : `Run quackback doctor${profileFlag} to check compatibility. Older servers may lack this API route.`
  } else if (
    status === 409 &&
    serverCode === 'BILLING_CHANGES_OFF' &&
    path.startsWith('/billing/')
  ) {
    code = 'conflict'
    message = 'Subscription changes through the API are off.'
    hint = 'Open Plan & billing in your workspace settings.'
  } else if (status === 409 && serverCode === 'BILLING_PENDING' && path.startsWith('/billing/')) {
    code = 'conflict'
    message = 'Quackback could not complete this billing request.'
    hint = `An earlier request can block billing changes for up to 11 minutes. Do not repeat it. Check the original review. Run quackback billing status${profileFlag} and quackback billing invoices${profileFlag} to check for updates.`
  } else if (status === 409) {
    code = 'conflict'
    message = 'The requested change conflicts with current workspace data.'
    hint = path.startsWith('/imports/')
      ? 'Check the import status and review a new plan before applying changes.'
      : path.startsWith('/billing/')
        ? `Run quackback billing status${profileFlag} to check the current subscription before you create a new review.`
        : 'Check the current record in the same workspace. Resolve the conflict before you try again.'
  } else if (status === 410) {
    code = 'expired'
    message = 'This plan or receipt has expired. Review a fresh plan.'
  } else if (status === 412) {
    code = 'stale_plan'
    if (
      serverCode === 'REVISION_MISMATCH' &&
      policy &&
      'command' in policy &&
      ['workflows update', 'workflows status', 'workflows restore'].includes(policy.command)
    ) {
      message = 'The workflow no longer matches the revision you supplied.'
      hint = `Set WORKFLOW_ID to the workflow ID. Run quackback workflows get "$WORKFLOW_ID"${profileFlag} and review the latest workflow. Use its status and updatedAt as JSON in --revision or in the revision field of the request body.`
    } else message = 'The destination changed. Review a new plan.'
  } else if (status === 413) {
    code = 'too_large'
    message = 'The request is too large for this server.'
    if (policy && 'binary' in policy && policy.binary) hint = 'Use a smaller file.'
    else if (
      !hasContent ||
      policy?.effect === 'read' ||
      path === '/billing/reviews' ||
      path === '/billing/changes' ||
      path === '/imports/runs' ||
      path === '/imports/websites' ||
      path === '/setup'
    )
      hint = 'Ask an administrator to check the request size limits on the server and any proxy.'
    else
      hint =
        'Shorten the text or send fewer items. For a small request, check the server and proxy limits.'
  } else if (status === 423) {
    code = 'locked'
    message = 'This change is locked by the workspace.'
  } else if (status === 429) {
    code = 'rate_limited'
    message = 'The workspace rate limit was reached.'
    hint =
      retryAfterSeconds === undefined
        ? 'Wait before retrying.'
        : `Retry after ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}.`
  } else if (status >= 500) {
    code = 'server_error'
    message = 'The workspace could not complete the request.'
    hint = requestId
      ? 'Try again later. If the error continues, share the request ID with your workspace administrator.'
      : 'Try again later. If the error continues, ask your workspace administrator to check the server.'
  }
  if (path === '/me/permissions' && (status === 404 || status === 406)) {
    hint = `Run quackback doctor${profileFlag} and check that this workspace supports GET /me/permissions.`
  }
  if (policy && 'command' in policy) {
    if (status === 409 && policy.command === 'portal-invitations cancel')
      hint = `Run quackback portal-invitations list --json --all --limit 100${profileFlag} to check the invitation. If the status is expired, there is no need to cancel. You can cancel only held or pending invitations.`
    if (status === 404 && policy.command === 'portal-invitations resend')
      hint = `Run quackback portal-invitations list --json --all --limit 100${profileFlag} to check the workspace, invitation ID and status. You can resend only a pending invitation that has not expired.`
  }
  if (serverCode === 'GRANT_CEILING' && status >= 400 && status < 500) {
    message = 'Your role or key cannot grant this access.'
    hint =
      path === '/me' || path === '/me/permissions'
        ? 'Ask a workspace administrator to check your role and key permissions.'
        : `Run quackback access permissions${profileFlag} to check your role and key permissions. To grant billing access, your key also needs write:billing.`
  } else if (
    serverCode &&
    status >= 400 &&
    status < 500 &&
    Object.hasOwn(managementErrors, serverCode)
  ) {
    const [description, action] = managementErrors[serverCode]!
    message = description
    hint = forWorkspace(action, profileFlag)
  }
  if (importHint && serverCode && status >= 400 && status < 500) {
    hint = forWorkspace(importHint, profileFlag)
    code = serverCode.toLowerCase()
    message = record ? 'Check import record ' + record + '.' : 'The selected import needs review.'
    if (
      status === 404 &&
      serverCode === 'IMPORT_NOT_FOUND' &&
      policy &&
      'via' in policy &&
      (policy.via === 'import status' || policy.via === 'import verify')
    ) {
      message = 'The workspace could not confirm this import run.'
      hint = `Run quackback auth status${profileFlag} to check the original workspace and key. Compare the run ID with review.planId in the plan file. The plan may still need approval or may have expired. Check the destination before you retry.`
    }
  }
  let invalidFields: string[] | undefined
  let helpArgs: string[] | undefined
  if (
    !hint &&
    status === 400 &&
    (serverCode === 'BAD_REQUEST' || serverCode === 'VALIDATION_ERROR') &&
    validation
  ) {
    // Never echo server prose or unrecognized keys. Iterate the inputs we
    // actually sent and check for the field error shape returned by the API.
    const errors = object(error.details) && object(error.details.errors) ? error.details.errors : {}
    const invalid = [...validation.labels].filter(
      ([name]) =>
        Object.hasOwn(errors, name) && Array.isArray(errors[name]) && errors[name].length > 0
    )
    const describe = ['api', 'describe', validation.method, validation.template]
    hint =
      (invalid.length ? 'Check ' + invalid.map(([, label]) => label).join(', ') + '. ' : '') +
      'Run quackback ' +
      describe.join(' ') +
      ' to check the input requirements.'
    helpArgs = [...describe, '--json']
    if (invalid.length) invalidFields = invalid.map(([name]) => name)
  }
  return new Problem(
    code,
    message,
    exit,
    {
      serverCode,
      requestId,
      requiredScope: code === 'missing_scope' ? missingScope : undefined,
      hint,
      helpArgs,
      invalidFields,
      record,
      retryAfterSeconds,
      retryable: status === 429 || status >= 500,
    },
    status
  )
}

function retryDelay(headers: Headers) {
  const value = headers.get('retry-after')
  if (!value) return
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  // Accept only HTTP dates that round trip. Never echo untrusted header text.
  const date = new Date(value)
  if (Number.isFinite(date.getTime()) && date.toUTCString() === value)
    return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 1000))
  return undefined
}

export class Client {
  readonly origin: string
  readonly store?: Store
  readonly profile?: string
  readonly workspaceId?: string
  readonly #key?: string
  readonly #keySource: KeySource
  // Populated only after verifying GET /me for this command. Never used for authorization.
  confirmation?: string
  constructor(
    creds: Credentials | { origin: string; key?: never; profile?: never; workspaceId?: never },
    source: 'environment' | 'provided' = 'provided'
  ) {
    this.origin = originOf(creds.origin)
    this.#key = creds.key === undefined ? undefined : tokenOf(creds.key)
    this.profile = creds.profile
    this.store = 'store' in creds ? creds.store : undefined
    this.#keySource = creds.profile ? 'profile' : source
    this.workspaceId = creds.workspaceId
  }

  get destination() {
    return { origin: this.origin, profile: this.profile ?? null }
  }
  // Saved names are validated by Profiles. Keep credentials out of suggested commands.
  get profileArgument() {
    return this.profile && profileArgument(this.profile, this.#key)
  }
  get profileFlag() {
    return this.profileArgument ? ' --profile ' + this.profileArgument : ''
  }
  // Paths are provided by registered operations. No absolute URL, arbitrary
  // header or fetched schema can change where the bearer token is sent.
  async request(path: string, opts: Request = {}): Promise<Reply> {
    const response = await this.send(path, opts)
    if (response.status === 204 && response.body === null && opts.method === 'DELETE')
      return { data: null }
    if (
      !object(response.body) ||
      !Object.hasOwn(response.body, 'data') ||
      response.body.error != null
    ) {
      if (response.stage) throw previewUnknown()
      if (opts.method && opts.method !== 'GET' && !opts.preview)
        throw uncertain(path, opts.method, this.profileFlag)
      throw protocolError()
    }
    if (path === '/me' && this.#key && JSON.stringify(response.body.data).includes(this.#key))
      throw protocolError()
    return {
      data: response.body.data,
      meta: object(response.body.meta) ? response.body.meta : undefined,
      etag: response.headers.get('etag') ?? undefined,
    }
  }
  // Only this constructor takes the operator token. Keeping setup out of
  // the API key catalog prevents generic commands from dispatching it.
  static async provision(
    origin: string,
    token: string,
    input: { workspaceName: string; adminEmail: string; adminName: string }
  ) {
    const response = await new Client({ origin, key: token }).send(
      '/setup',
      { method: 'POST', body: input },
      'setup'
    )
    if (
      response.status !== 201 ||
      !object(response.body) ||
      response.body.error != null ||
      !object(response.body.data)
    )
      throw uncertain()
    return response.body.data
  }
  static specAt(origin: string) {
    return new Client({ origin }).publicSpec()
  }
  async publicSpec() {
    const { body } = await this.send('/openapi/json', {}, false)
    if (!object(body) || typeof body.openapi !== 'string' || !object(body.paths))
      throw protocolError()
    return {
      openapi: body.openapi,
      version:
        object(body.info) && typeof body.info.version === 'string' ? body.info.version : null,
    }
  }

  async download(path: string) {
    const response = await this.send(path, {}, true, true)
    if (!(response.body instanceof Response)) throw protocolError()
    return response.body
  }

  private async send(
    path: string,
    opts: Request,
    auth: boolean | 'setup' = true,
    download = false
  ) {
    if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*$/.test(path))
      usage('Invalid API route.')
    const url = new URL(this.origin + '/api/v1' + path)
    for (const [key, value] of Object.entries(opts.query ?? {})) url.searchParams.set(key, value)
    const method = opts.method ?? 'GET'
    if (!auth && (method !== 'GET' || path !== '/openapi/json')) usage('Invalid public operation.')
    if (
      auth === 'setup' &&
      (method !== 'POST' || path !== '/setup' || opts.query || opts.preview || download)
    )
      usage('Invalid setup operation.')
    const policy =
      auth === true ? checkOperation(method, path, opts.query, opts.preview) : undefined
    const mutates = auth === 'setup' || (policy?.effect === 'write' && !opts.preview)
    const stage = policy?.effect === 'stage'
    const format = policy && 'download' in policy ? policy.download : undefined
    if (!!format !== download)
      throw new Problem(
        'unsupported_operation',
        'Use the dedicated file download command for archives.'
      )
    const headers: Record<string, string> = {
      Accept: format ? format + ', application/json' : 'application/json',
      ...(download ? { 'Accept-Encoding': 'identity' } : {}),
      'User-Agent': 'quackback-cli/' + pkg.version,
    }
    if (auth) {
      if (!this.#key)
        throw new Problem('credentials_required', 'Choose a credential for this operation.', 3)
      headers.Authorization = 'Bearer ' + this.#key
    }
    const binary = opts.body instanceof Uint8Array
    if (binary !== !!(policy && 'binary' in policy && policy.binary))
      throw new Problem(
        'unsupported_operation',
        'This API operation requires a different body format.'
      )
    if (opts.body !== undefined)
      headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json'
    if (opts.revision) headers['If-Match'] = opts.revision
    const body =
      opts.body === undefined
        ? undefined
        : opts.body instanceof Uint8Array
          ? new Uint8Array(opts.body)
          : JSON.stringify(opts.body)
    const deadline = Math.min(
      opts.deadline ?? Infinity,
      Date.now() +
        (download ? 900000 : binary ? 120000 : path === '/imports/websites' ? 30000 : 15000)
    )
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw timeout()
      const signal = AbortSignal.timeout(remaining)
      let response: Response | undefined, parsed: unknown
      try {
        response = await fetch(url, {
          method,
          headers,
          body,
          signal,
          redirect: 'manual',
          credentials: 'omit',
        })
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel()
          throw new Problem(
            'redirect_refused',
            'Quackback refused a redirect. Check the configured workspace origin.'
          )
        }
        if (method === 'GET' && attempt < 2 && [429, 502, 503, 504].includes(response.status)) {
          const wait = response.headers.has('retry-after')
            ? (retryDelay(response.headers) ?? Infinity) * 1000
            : 200 * 2 ** attempt
          if (wait <= 2000 && Date.now() + wait < deadline) {
            await response.body?.cancel()
            await delay(wait)
            continue
          }
        }
        if (download && response.ok) {
          if (
            response.status !== 200 ||
            !response.body ||
            response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== format
          ) {
            await response.body?.cancel()
            throw protocolError()
          }
          return { body: response, headers: response.headers, status: response.status, stage }
        }
        // HTTP 413 already tells us the request failed. Give optional error details one
        // second to arrive, even if a proxy leaves the response open.
        parsed =
          response.status === 413
            ? await bodyOf(response, AbortSignal.timeout(1000)).catch(() => null)
            : await bodyOf(response)
      } catch (e) {
        // A redirect can follow a successful write. Refuse the redirect in
        // every case, and preserve the uncertain outcome for reconciliation.
        if (stage) throw previewUnknown()
        if (mutates) throw uncertain(path, method, this.profileFlag)
        if (e instanceof Problem) throw e
        if (signal.aborted) throw timeout()
        if (
          method === 'GET' &&
          attempt < 2 &&
          (!response || response.ok) &&
          interruptedRead(e, response)
        ) {
          const wait = 200 * 2 ** attempt
          if (Date.now() + wait < deadline) {
            await delay(wait)
            continue
          }
        }
        throw new Problem('connection_failed', 'The CLI could not reach the workspace.', 1, {
          retryable: true,
          hint: 'Check the workspace URL and your network connection. For a self-hosted workspace, check the TLS certificate.',
        })
      }
      if (!response.ok) {
        const error = serverError(
          response.status,
          parsed,
          response.headers,
          path,
          method,
          this.#keySource,
          this.profileFlag,
          body !== undefined && body !== '{}',
          this.#key,
          policy,
          opts.validation
        )
        if (response.status === 413 && opts.body instanceof Uint8Array && assetPath(path)) {
          const bytes = opts.body.byteLength
          throw new Problem(
            'too_large',
            'The server rejected this upload of ' + bytes + ' bytes.',
            1,
            {
              requestId: error.details.requestId,
              serverCode: error.details.serverCode,
              current: bytes,
              hint: 'Use a smaller file.',
              retryable: false,
            },
            413
          )
        }
        if (stage && (response.status >= 500 || response.status === 408))
          throw previewUnknown(error.details)
        if (mutates && (response.status >= 500 || response.status === 408)) {
          const unknown = uncertain(path, method, this.profileFlag)
          throw new Problem(unknown.code, unknown.message, unknown.exit, {
            ...error.details,
            ...unknown.details,
          })
        }
        throw error
      }
      return { body: parsed, headers: response.headers, status: response.status, stage }
    }
  }
}
