import { object, Problem, sanitize } from '../result'
import type { Api } from './compatibility'
import sharedScopes from './shared-scopes.json'
import type { IdentityResponse } from './wire.generated'

// The pinned schema names the current server's flags. Older installations
// can return a subset. Treat an absent capability as unknown, never granted.
export type Identity = Omit<IdentityResponse, 'capabilities' | 'deployment' | 'api'> & {
  api?: Api
  capabilities: Partial<IdentityResponse['capabilities']>
  deployment?: Deployment
}
type DeploymentResponse = NonNullable<IdentityResponse['deployment']>
export type Deployment = Partial<DeploymentResponse> & Pick<DeploymentResponse, 'entitlements'>
export type Hosting = DeploymentResponse['hosting']

const scopes = new Set([
  ...sharedScopes,
  'read:billing',
  'write:billing',
  'read:access',
  'write:access',
  'read:exports',
  'write:exports',
  'read:account',
  'write:account',
])

export function knownScope(value: unknown): value is string {
  return typeof value === 'string' && scopes.has(value)
}

const capabilities = [
  'exportRead',
  'exportCreate',
  'billingRead',
  'billingManage',
  'feedbackRead',
  'ticketRead',
  'changelogRead',
  'workflowRevisions',
  'inboundAddresses',
  'changelogDelivery',
  'articleTargeting',
  'changelogPublish',
  'articleRead',
  'articleManage',
  'messengerChange',
  'importPosts',
  'importDrafts',
  'importWebsite',
] satisfies (keyof IdentityResponse['capabilities'])[]

export function readCapabilities(value: unknown): Identity['capabilities'] {
  const result: Identity['capabilities'] = {}
  if (object(value))
    for (const key of capabilities) {
      const flag = value[key]
      if (typeof flag === 'boolean') result[key] = flag
    }
  return result
}

export function isHosting(v: unknown): v is Hosting {
  return v === 'cloud' || v === 'self-hosted'
}
export function hostLabel(hosting?: Hosting) {
  return hosting === 'cloud'
    ? 'Cloud'
    : hosting === 'self-hosted'
      ? 'Self-hosted'
      : 'Hosting unknown'
}
export function workspaceName(v: unknown) {
  if (typeof v !== 'string') return undefined
  const name = sanitize(v).replace(/\s+/g, ' ').trim().slice(0, 220)
  return name || undefined
}
function optionalFlag(value: unknown) {
  if (value === undefined || typeof value === 'boolean') return value
  throw new Problem('invalid_response', 'The server returned an invalid workspace capability.')
}

export function deployment(v: unknown): Deployment | undefined {
  if (v == null) return undefined
  if (
    !object(v) ||
    (v.protocol !== undefined &&
      (typeof v.protocol !== 'number' || !Number.isSafeInteger(v.protocol) || v.protocol < 1)) ||
    (v.entitlements !== undefined && !object(v.entitlements))
  )
    throw new Problem('invalid_response', 'The server returned incomplete workspace capabilities.')
  const entitlements: Record<string, boolean> = {}
  if (object(v.entitlements)) {
    for (const name of Object.keys(planLabels)) {
      const flag = optionalFlag(v.entitlements[name])
      if (flag !== undefined) entitlements[name] = flag
    }
  }
  return {
    protocol: v.protocol,
    hosting: isHosting(v.hosting) ? v.hosting : undefined,
    browserLogin: optionalFlag(v.browserLogin),
    billing: typeof v.billing === 'boolean' ? v.billing : undefined,
    subscriptionChanges: optionalFlag(v.subscriptionChanges),
    canUpgrade: typeof v.canUpgrade === 'boolean' ? v.canUpgrade : undefined,
    canManageBilling: typeof v.canManageBilling === 'boolean' ? v.canManageBilling : undefined,
    entitlements,
  }
}

export function destinationLabel(
  origin: string,
  name?: string,
  id?: string,
  hosting?: Hosting,
  profile?: string
) {
  return [hostLabel(hosting), name, id, origin, profile && 'profile ' + profile]
    .filter(Boolean)
    .join(' · ')
}

const planRequirements = new Map([
  ['audit list', 'auditLog'],
  // The server gates discovery and creation. After a plan change, keep
  // management of individual macros available for cleanup.
  ['macros list', 'aiDrafts'],
  ['macros create', 'aiDrafts'],
  ['webhooks create', 'webhooks'],
  ['workflows create', 'workflows'],
])
const planLabels: Record<string, string> = {
  apiAccess: 'API access',
  webhooks: 'Webhook creation',
  workflows: 'Workflow creation',
  aiAssistant: 'AI Assistant',
  auditLog: 'Audit log',
  aiDrafts: 'Macro library',
}

const unknownBilling =
  'This server did not report hosting or billing support. You may need a newer CLI.'
const unknownChanges =
  'This server did not report support for this change. You may need a newer CLI.'

function changeSupport(d: Deployment) {
  if (d.canUpgrade || d.canManageBilling) return true
  if (d.canUpgrade === false && d.canManageBilling === false) return false
  return undefined
}

export function subscriptionChangeRestriction(d: Deployment | undefined) {
  if (!d?.hosting || d.billing === undefined) return unknownBilling
  return d.billing && d.subscriptionChanges === false
    ? 'This workspace does not accept subscription changes through the API. Open Plan & billing in your workspace settings.'
    : undefined
}

export function deploymentRestriction(
  command: string,
  d: Deployment | undefined,
  billingManager = false
): string | undefined {
  const change =
    /^billing (portal|trial|upgrade|switch|downgrade|cancel|resume|branding|branding-remove)$/.test(
      command
    )
  // Older servers without deployment data can still answer billing reads.
  if (!d) return change || command === 'billing apply' ? unknownBilling : undefined
  // A managed workspace can temporarily lack its subscription data. Looking
  // up a receipt only needs the original personal key and billing permission.
  if (command === 'billing review' && d.hosting === 'cloud') return
  if (command.startsWith('billing ')) {
    if (!d.hosting || d.billing === undefined) return unknownBilling
    if (!d.billing || d.hosting !== 'cloud')
      return 'Cloud billing is unavailable on this workspace.'
  }
  // The provider decides plan-specific eligibility when reviewing a change.
  // These are the same prerequisites as the server's reviewSelection.
  // Keep saved reviews accessible for reconciliation after the plan changes.
  if (change) {
    const restriction = subscriptionChangeRestriction(d)
    if (restriction || !billingManager) return restriction
    const support =
      command === 'billing portal'
        ? d.canManageBilling
        : command === 'billing trial'
          ? d.canUpgrade
          : changeSupport(d)
    if (support === undefined) return unknownChanges
    if (support) return
    if (command === 'billing portal') return 'This subscription does not offer the billing portal.'
    if (command === 'billing trial') return 'This subscription does not offer new trials.'
    return 'This subscription does not accept new changes.'
  }
  const key = planRequirements.get(command)
  if (key && d.entitlements[key] === false)
    return (
      (planLabels[key] ?? key) +
      ' is outside this workspace’s plan. A different key cannot enable it.'
    )
  return undefined
}

type Feature = { feature: string; state: 'available' | 'unavailable' | 'unknown'; reason: string }
export function diagnostics(me: Identity | null) {
  const d = me?.deployment
  const rows: Feature[] = []
  const add = (
    feature: string,
    flag: boolean | undefined,
    ready: string,
    blocked: string,
    unknown = 'Server did not report support.'
  ) => {
    rows.push({
      feature,
      state: flag === undefined ? 'unknown' : flag ? 'available' : 'unavailable',
      reason: flag === undefined ? unknown : flag ? ready : blocked,
    })
  }
  add(
    'Profiles and writes',
    !!me,
    'Workspace identity verified. Each operation checks its own grants.',
    'A verified GET /me response is required.'
  )
  add(
    'Browser login',
    d && d.protocol === 1 ? d.browserLogin : undefined,
    'Approve scoped personal access in this workspace.',
    'Personal key creation is disabled.',
    d ? 'Use a compatible CLI and server version.' : 'Use a scoped key with --url.'
  )
  for (const [label, flag, need] of [
    [
      'Feedback import',
      'importPosts',
      'settings management, private feedback, post creation and author assignment',
    ],
    [
      'Draft import',
      'importDrafts',
      'settings management, article read and Help Center management',
    ],
    ['Workspace export', 'exportCreate', 'write:exports and access to all included data'],
  ] as const) {
    add(
      label,
      me?.capabilities[flag],
      'Authority verified. Resource and quota checks still apply.',
      'Check key scopes and role permissions for ' + need + '.'
    )
  }
  const billingKey = me?.keyKind === 'personal' && !!me.scopePrincipalId && !!me.scopes?.length
  const restriction = subscriptionChangeRestriction(d)
  add(
    'Cloud billing',
    d?.hosting
      ? d.hosting === 'cloud' && d.billing && billingKey && me?.capabilities.billingRead === true
      : undefined,
    restriction
      ? 'Read subscription status.'
      : 'Read subscription status. Changes require a billing review.',
    d?.hosting === 'self-hosted'
      ? 'Only Cloud workspaces have a subscription.'
      : !d?.billing
        ? 'Billing is unavailable on this workspace.'
        : 'Use a personal key with read:billing and billing.manage.',
    unknownBilling
  )
  if (d?.hosting === 'cloud') {
    const canChange =
      d.billing && !restriction && billingKey && me?.capabilities.billingManage === true
    add(
      'Upgrade',
      canChange && changeSupport(d),
      'Request a billing review before confirming.',
      restriction ?? 'Check write:billing, billing.manage and available plan changes.',
      restriction ?? unknownChanges
    )
    add(
      'Manage subscription',
      canChange && d.canManageBilling,
      'Subscription management is enabled.',
      restriction ?? 'Requires a manageable subscription and billing authority.',
      restriction ?? unknownChanges
    )
  }
  add(
    'Operator setup',
    me ? false : undefined,
    '',
    'This workspace is already configured. Setup needs an unclaimed self-hosted installation and its operator token.'
  )
  for (const [feature, enabled] of Object.entries(d?.entitlements ?? {})) {
    if (!enabled)
      add(
        Object.hasOwn(planLabels, feature) ? planLabels[feature]! : feature,
        false,
        '',
        'Outside the current plan. Local permissions cannot add it.'
      )
  }
  return rows
}
