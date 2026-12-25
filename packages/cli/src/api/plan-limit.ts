import { object, Problem } from '../result'

// Tier limits use a flat response instead of the usual nested API error.
// Render locally known labels and bounded counts. Never echo server prose.
const counters: Readonly<Record<string, string>> = {
  maxBoards: 'board',
  maxPosts: 'post',
  maxTeamSeats: 'team seat',
  maxStatusComponents: 'status component',
  maxCustomRoles: 'custom role',
  maxSendingDomains: 'sending domain',
  aiTokensPerMonth: 'monthly AI token',
  emailsPerMonth: 'monthly email',
  maxInboundEmailAddresses: 'inbound address',
  maxHelpCenterLocales: 'Help Center language',
  maxStatusSubscribers: 'status subscriber',
  maxStatusMonitors: 'status monitor',
  maxStatusMonitorLocations: 'monitor location',
  portalInvitesPerDay: 'daily portal invitation',
  teamInvitesPerDay: 'daily team invitation',
  apiRequestsPerMonth: 'monthly API request',
  apiRequestsPerMinute: 'per-minute API request',
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

// The server also uses 402 for features that are disabled on a particular
// workspace. Plan names and feature identifiers below are display vocabulary,
// never a source of authority. Explicit overrides can deny a bundled feature.
const features: Readonly<Record<string, string>> = {
  customDomain: 'custom domains',
  sso: 'single sign-on',
  aiAssistant: 'the AI assistant',
  aiInsights: 'AI insights',
  aiDrafts: 'AI drafts and the macro library',
  aiArticleTranslation: 'AI translation',
  workflows: 'workflows',
  apiAccess: 'API access',
  mcpServer: 'the MCP server',
  webhooks: 'webhooks',
  auditLog: 'the audit log',
  hideBranding: 'branding removal',
}
const plans = new Map([
  ['free', 'Free'],
  ['pro', 'Pro'],
  ['business', 'Business'],
  ['enterprise', 'Enterprise'],
])

function plan(value: unknown) {
  return typeof value === 'string' && plans.has(value) ? value : undefined
}

function entitlementProblem(
  body: Record<string, unknown>,
  requestId: string | undefined,
  profileFlag: string
) {
  const entitlement =
    typeof body.entitlement === 'string' && Object.hasOwn(features, body.entitlement)
      ? body.entitlement
      : undefined
  const currentPlan = plan(body.currentPlan)
  const minimum = plan(body.requiredPlan)
  const order = [...plans.keys()]
  const requiredPlan =
    minimum && (!currentPlan || order.indexOf(minimum) > order.indexOf(currentPlan))
      ? minimum
      : undefined
  const feature = entitlement ? features[entitlement] : 'this feature'
  let message = `The workspace plan does not enable ${feature}.`
  if (currentPlan) message += ` This workspace is on ${plans.get(currentPlan)}.`
  if (requiredPlan) message += ` The server lists ${plans.get(requiredPlan)} as the minimum plan.`
  return new Problem(
    'entitlement_required',
    message,
    1,
    {
      serverCode: 'entitlement_required',
      requestId,
      entitlement,
      currentPlan,
      requiredPlan,
      retryable: false,
      hint: `Ask a billing administrator to check quackback billing status${profileFlag} and review feature access.`,
    },
    402
  )
}

function limitHint(limit: string | undefined, max: number | undefined, profileFlag: string) {
  if (limit === 'maxCustomRoles') {
    return `Run quackback roles list${profileFlag} to review existing roles or ask a billing administrator to check the plan.`
  }
  // Billing usage does not list the rolling limits for invitation emails.
  if (limit === 'teamInvitesPerDay' || limit === 'portalInvitesPerDay') {
    if (max === 0 || max === undefined) {
      return 'Ask a workspace administrator to check the daily invitation limit.'
    }
    return 'Each invitation email counts for 24 hours. Canceling an invitation does not lower the count. Try again when the count is below the limit.'
  }
  if (!limit || limit === 'maxStatusMonitorLocations' || limit === 'apiRequestsPerMinute') {
    return 'Ask a workspace administrator to check this limit before trying again.'
  }
  return `Check quackback billing usage${profileFlag} or ask a billing administrator to review the plan.`
}

// A resend keeps the original role. Editing a role and assigning one have different remedies.
function lockedRoleHint(path: string, method: string, profileFlag: string) {
  if (path.startsWith('/roles/')) {
    if (method === 'DELETE') {
      return `Run quackback roles list${profileFlag} --json to check permissions. For --reassign-to, use the ID of a built-in role other than Owner. Look for isSystem set to true. Choose only the access these members need. If you cannot check permissions, ask an administrator.`
    }
    return 'People who already have this role keep their access. Ask a billing administrator to review the plan.'
  }
  if (path.startsWith('/invitations/') && path.endsWith('/resend')) {
    return `Run quackback invitations list${profileFlag} to check the pending invitation. Resending cannot change its role. Ask an administrator to review the plan. Canceling stops all existing links. A new invitation counts toward the daily limit.`
  }
  if (path === '/keys' || path.startsWith('/keys/')) {
    return `Run quackback keys roles${profileFlag} --json to find built-in roles with isSystem and grantable set to true. Set ROLE_ID to a role ID. Run quackback roles get "$ROLE_ID"${profileFlag} --json to check its permissions. Choose a role that grants only the access the key needs. If you cannot check permissions, ask an administrator.`
  }
  return `Run quackback roles list${profileFlag} --json to check permissions. Use a built-in role other than Owner. Choose one that grants only the access this person needs. If you cannot see the permissions, ask an administrator.`
}

export function planLimitProblem(
  body: unknown,
  requestId: string | undefined,
  profileFlag: string,
  path: string,
  method: string
) {
  if (!object(body)) return
  if (body.error === 'entitlement_required') return entitlementProblem(body, requestId, profileFlag)
  if (body.error !== 'tier_limit_exceeded') return
  const limit =
    typeof body.limit === 'string' && Object.hasOwn(counters, body.limit) ? body.limit : undefined
  const max = limit ? count(body.max) : undefined
  const current = limit ? count(body.current) : undefined
  const locked =
    limit === 'maxCustomRoles' && path !== '/roles' && current === undefined && max === undefined
  let message = 'The workspace plan does not allow this action.'
  if (locked) {
    message = 'The workspace plan locks custom roles.'
  } else if (limit) {
    message = `This action exceeds the workspace’s ${counters[limit]} limit`
    message += max === undefined ? '.' : ` of ${max}.`
    if (current !== undefined) message += ` Current usage is ${current}.`
  }
  return new Problem(
    'tier_limit_exceeded',
    message,
    1,
    {
      serverCode: body.error,
      requestId,
      limit,
      max,
      current,
      retryable: false,
      hint: locked ? lockedRoleHint(path, method, profileFlag) : limitHint(limit, max, profileFlag),
    },
    402
  )
}
