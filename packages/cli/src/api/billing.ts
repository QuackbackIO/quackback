import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { writeJson, writeNew } from '../files'
import { confirm } from '../prompt'
import { yesOption, type Spec } from '../registry'
import { object, Problem, sanitize, table, usage, type Options, type Result } from '../result'
import { protocolError, type Client } from './client'
import { deploymentRestriction, subscriptionChangeRestriction, type Identity } from './hosting'
import { readArtifact, target, type Target } from './plans'
import { configDir, privateDirectory } from './profiles'
import type { BillingRequest, BillingReview } from './wire.generated'

type Selection = BillingRequest['selection']
type Action = Selection['action']
const plan = (s: unknown): s is 'pro' | 'business' | 'enterprise' =>
  s === 'pro' || s === 'business' || s === 'enterprise'
const period = (s: unknown): s is 'monthly' | 'annual' => s === 'monthly' || s === 'annual'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const money = (n: number) => 'US$' + (n / 100).toFixed(2)
type PendingDowngrade = NonNullable<BillingReview['terms']['scheduledDowngrade']>

function renewalDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}

function lowerPlan(from: unknown, to: unknown) {
  return (
    (from === 'enterprise' && (to === 'business' || to === 'pro')) ||
    (from === 'business' && to === 'pro')
  )
}

function pendingDowngrade(value: unknown, from: unknown): PendingDowngrade | undefined {
  if (value === undefined) return undefined
  if (
    !object(value) ||
    !lowerPlan(from, value.planId) ||
    !period(value.billingPeriod) ||
    !renewalDate(value.effectiveAt) ||
    typeof value.brandingRemoval !== 'boolean' ||
    typeof value.revision !== 'string' ||
    !uuid.test(value.revision)
  )
    throw protocolError()
  return value as PendingDowngrade
}

function pendingLine(change: PendingDowngrade) {
  return (
    'Scheduled  ' +
    change.planId +
    ' · ' +
    change.billingPeriod +
    (change.brandingRemoval ? ' · add branding removal' : '') +
    ' · ' +
    change.effectiveAt
  )
}
const amount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const planChanges = ['upgrade', 'switch', 'downgrade']
const billedActions = [...planChanges, 'resume']
const chargeActions = [...planChanges, 'branding']
const completed = [
  'checkout_required',
  'portal_ready',
  'updated',
  'scheduled',
  'downgraded',
  'started',
  'already_started',
]
const outcomes = [...completed, 'pending', 'unknown', 'declined']
const permission = 'billing.manage (personal key only)'
const kind = 'quackback.billing'

function select(action: Action, id: string | undefined, opts: Options): Selection {
  switch (action) {
    case 'upgrade':
    case 'switch':
    case 'downgrade':
      if (!plan(id))
        usage(
          (flag) =>
            'Choose pro, business or enterprise. Run quackback billing plans' +
            flag +
            ' to compare plans and prices. For the free plan use billing cancel.'
        )
      if (!period(opts.period)) usage('Choose --period monthly or --period annual explicitly.')
      return {
        action,
        planId: id,
        billingPeriod: opts.period,
        ...(opts.brandingRemoval ? { brandingRemoval: true } : {}),
      }
    case 'trial':
      if (!plan(id))
        usage(
          (flag) =>
            'Choose pro, business or enterprise. Run quackback billing plans' +
            flag +
            ' to compare plans and prices.'
        )
      return { action, planId: id }
    case 'portal':
      if (opts.flow !== 'card' && opts.flow !== 'details')
        usage('Use --flow card or --flow details.')
      return { action, flow: opts.flow }
    case 'branding':
      if (!period(opts.period)) usage('Choose --period monthly or --period annual explicitly.')
      return { action, billingPeriod: opts.period }
    case 'branding-remove':
    case 'cancel':
    case 'resume':
      return { action }
    default:
      throw protocolError()
  }
}

// Reject a partial or mismatched review before any confirmation. Receipts
// and saved terms may arrive in a different key order from the original.
function checkedReview(data: unknown, destination: Target, expected?: Selection): BillingReview {
  if (
    !object(data) ||
    data.workspaceId !== destination.workspaceId ||
    typeof data.reviewId !== 'string' ||
    !uuid.test(data.reviewId) ||
    typeof data.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.revision) ||
    typeof data.status !== 'string' ||
    !['reviewed', ...outcomes].includes(data.status) ||
    typeof data.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(data.expiresAt)) ||
    !object(data.terms) ||
    !object(data.terms.selection)
  )
    throw protocolError()
  const t = data.terms
  const s = data.terms.selection
  const pending = pendingDowngrade(t.scheduledDowngrade, t.currentPlan)
  let request: Selection
  try {
    request = select(s.action as Action, s.planId as string, {
      period: s.billingPeriod as string,
      flow: s.flow as string,
      brandingRemoval: s.brandingRemoval === true,
    })
  } catch {
    throw protocolError()
  }
  if (
    !isDeepStrictEqual(s, request) ||
    (expected && !isDeepStrictEqual(request, expected)) ||
    t.currency !== 'usd' ||
    !(t.currentPlan === 'free' || plan(t.currentPlan)) ||
    !(t.planId === 'free' || plan(t.planId)) ||
    !(t.currentPeriod === null || period(t.currentPeriod)) ||
    !(t.billingPeriod === null || period(t.billingPeriod)) ||
    [t.planCents, t.addOnCents, t.trialDays].some((n) => n !== null && !amount(n)) ||
    typeof t.brandingRemoved !== 'boolean' ||
    typeof t.trialActive !== 'boolean' ||
    [t.currentStatus, t.trialEndsAt, t.cancellationAt, t.renewalAt].some(
      (field) => field !== null && typeof field !== 'string'
    ) ||
    ('planId' in request && t.planId !== request.planId) ||
    ('billingPeriod' in request && t.billingPeriod !== request.billingPeriod) ||
    (billedActions.includes(request.action) &&
      (!t.planCents || !period(t.billingPeriod) || !plan(t.planId))) ||
    ((request.action === 'branding' || s.brandingRemoval) && !t.addOnCents) ||
    (pending && (t.trialActive || !!t.cancellationAt || !period(t.currentPeriod))) ||
    (t.effectiveAt !== undefined &&
      (request.action !== 'downgrade' ||
        !renewalDate(t.effectiveAt) ||
        !lowerPlan(t.currentPlan, t.planId) ||
        !period(t.currentPeriod) ||
        t.trialActive ||
        !!t.cancellationAt ||
        (pending && pending.effectiveAt !== t.effectiveAt))) ||
    (request.action === 'resume' &&
      ((!t.cancellationAt && !pending) ||
        t.planId !== t.currentPlan ||
        t.billingPeriod !== t.currentPeriod)) ||
    (request.action === 'cancel' && (t.planId !== 'free' || t.planCents !== 0)) ||
    (request.action === 'trial' && !t.trialDays) ||
    (['cancel', 'downgrade'].includes(request.action) && !object(t.impact))
  )
    throw protocolError()
  if (t.impact !== null) {
    const i = t.impact
    if (
      !object(i) ||
      i.planId !== t.planId ||
      ![i.issues, i.info].every(
        (list) =>
          Array.isArray(list) &&
          list.every((item) => object(item) && typeof item.message === 'string')
      ) ||
      !Array.isArray(i.featuresDisabled) ||
      !i.featuresDisabled.every((f) => typeof f === 'string')
    )
      throw protocolError()
  }
  return data as unknown as BillingReview
}

const actions: Record<Action, string> = {
  upgrade: 'Upgrade to a paid plan',
  switch: 'Change the billing period or move to a higher plan',
  downgrade: 'Move to a lower paid plan after checking limits',
  cancel: 'Move the workspace to Free',
  resume: 'Keep the current plan and undo a scheduled downgrade or cancellation',
  trial: 'Start an eligible trial',
  portal: 'Request a private link to manage payment or billing details',
  branding: 'Buy the branding removal add-on',
  'branding-remove': 'Remove the branding add-on',
}

const trialCancellationWarning =
  'This ends your trial now. The workspace moves to Free unless another plan applies. This change does not cancel billing for any separate branding add-on.'

const brandingChecks = (profileFlag: string) =>
  `Run quackback billing status${profileFlag} to check the add-on after the change. Updates can take time to appear. Run quackback billing invoices${profileFlag} to check for charges or credits.`

function missingTerms(action: Action, trialActive = false, profileFlag = '') {
  if (action === 'branding-remove')
    return 'Approval can restore Quackback branding immediately. ' + brandingChecks(profileFlag)
  if (action === 'cancel')
    return trialActive
      ? trialCancellationWarning
      : `The review does not show the end date. After approval, run quackback billing status${profileFlag} to check the plan and any scheduled end date.`
  if (action === 'trial')
    return `This trial does not start a paid plan or charge you. Run quackback billing status${profileFlag} after you approve to see when it ends.`
  return undefined
}

// Use only the validated profile flag in commands. Keep provider text out of approvals.
function approvalWarnings(t: BillingReview['terms'], profileFlag: string): string[] {
  const { action } = t.selection
  const warnings: string[] = []
  if (t.scheduledDowngrade && (action === 'downgrade' || action === 'cancel'))
    warnings.push('This replaces the scheduled downgrade.')
  const warning = missingTerms(action, t.trialActive, profileFlag)
  if (warning) warnings.push(warning)
  else if (t.effectiveAt)
    warnings.push(
      'You keep your current plan until renewal. Scheduling this change creates no charge or credit. Taxes and credits can change the next invoice.'
    )
  else if (action === 'resume')
    warnings.push(
      t.scheduledDowngrade
        ? 'Your current plan will renew at its existing price and billing period. Check the renewal date before you confirm.'
        : 'Check the renewal date and recurring price. You may need to complete checkout to restore automatic renewal.'
    )
  else if (chargeActions.includes(action))
    warnings.push(
      'The prices shown are recurring prices. The provider calculates credits, tax and the amount due now. Applying may charge your saved payment method immediately or require hosted checkout.'
    )
  return warnings
}

function isTrialCancellation(status: string, terms: BillingReview['terms']) {
  return status === 'downgraded' && terms.selection.action === 'cancel' && terms.trialActive
}

function changeLabel(t: BillingReview['terms']) {
  const s = t.selection
  if (s.action === 'cancel' && t.trialActive) return 'End the trial'
  if (s.action === 'resume' && t.scheduledDowngrade)
    return 'Cancel the downgrade and keep the current plan'
  return actions[s.action] + (s.action === 'portal' ? ' (' + s.flow + ')' : '')
}

function summary(review: BillingReview, origin: string) {
  const t = review.terms,
    s = t.selection
  // A receipt confirms the end of the trial. A separate grant can keep
  // the workspace on a higher plan, so Free is only the requested plan.
  if (isTrialCancellation(review.status, t)) {
    return [
      origin + ' · ' + review.workspaceId,
      'Trial    ' + sanitize(t.currentPlan),
      'Request  ' + actions.cancel,
      'Review   ' + review.reviewId,
    ].join('\n')
  }
  const endingTrial = s.action === 'cancel' && t.trialActive
  const lines = [
    origin + ' · ' + review.workspaceId,
    'Before   ' +
      [t.currentPlan, t.currentPeriod, t.currentStatus, t.trialActive ? 'trial' : '']
        .filter(Boolean)
        .map(sanitize)
        .join(' · '),
    t.renewalAt ? 'Renewal  ' + sanitize(t.renewalAt) : '',
    t.cancellationAt ? 'Ends     ' + sanitize(t.cancellationAt) : '',
    t.trialActive && t.trialEndsAt
      ? (endingTrial ? 'Original trial end  ' : 'Trial ends ') + sanitize(t.trialEndsAt)
      : '',
    t.scheduledDowngrade ? pendingLine(t.scheduledDowngrade) : '',
    (endingTrial && review.status !== 'reviewed' ? 'Request  ' : 'Change   ') + changeLabel(t),
    t.effectiveAt ? 'Starts   ' + t.effectiveAt : '',
    ['portal', 'branding-remove', 'branding'].includes(s.action)
      ? ''
      : (endingTrial ? 'Requested plan   ' : 'Plan     ') +
        [t.planId, t.billingPeriod].filter(Boolean).join(' · '),
    t.trialDays ? 'Trial    ' + t.trialDays + ' days' : '',
    t.planCents != null
      ? (endingTrial ? 'Requested price  ' : 'Plan     ') +
        money(t.planCents) +
        (t.billingPeriod ? ' / ' + (t.billingPeriod === 'annual' ? 'year' : 'month') : '')
      : '',
    t.addOnCents != null
      ? 'Add-on   ' +
        money(t.addOnCents) +
        (t.addOnCents ? ' / ' + (t.billingPeriod === 'annual' ? 'year' : 'month') : '')
      : t.brandingRemoved
        ? 'Current subscription includes branding removal.'
        : '',
    ...(t.impact?.issues ?? []).map((i) => 'Blocked  ' + sanitize(i.message)),
    ...(t.impact?.info ?? []).map((i) => 'Notice   ' + sanitize(i.message)),
    ...(t.impact?.featuresDisabled ?? []).map(
      (f) => (endingTrial ? 'May lose ' : 'Lose     ') + sanitize(f)
    ),
    'Review   ' + review.reviewId + ' · ' + review.status,
    review.status === 'reviewed' ? 'Expires  ' + sanitize(review.expiresAt) : '',
  ]
  return lines.filter(Boolean).join('\n')
}

async function connectBilling(
  opts: Options,
  operation: 'read' | 'write' | 'review',
  expected?: Target,
  savedReviewId?: string
) {
  const result = await target(opts, expected)
  const { me } = result
  const restriction = deploymentRestriction(
    operation === 'review' ? 'billing review' : 'billing status',
    me.deployment
  )
  if (restriction)
    throw new Problem('billing_unavailable', restriction, 1, {
      hint:
        savedReviewId && me.deployment?.hosting === 'cloud'
          ? `Run quackback billing review ${savedReviewId}${result.client.profileFlag} with the original key to check the receipt.`
          : undefined,
    })
  const write = operation !== 'read'
  if (
    me.keyKind !== 'personal' ||
    !me.scopePrincipalId ||
    !me.capabilities[write ? 'billingManage' : 'billingRead']
  )
    throw new Problem(
      'billing_access_required',
      'Billing requires a personal key with ' +
        (write ? 'write:billing' : 'read:billing') +
        ' and a teammate with billing.manage.',
      1,
      {
        hint: `Run quackback auth status${result.client.profileFlag} to check the active key. Grant billing access explicitly when creating a personal key in your account settings.`,
      }
    )
  return result
}

function checkPayment(profileFlag: string) {
  return `Run quackback billing status${profileFlag} to check the subscription. Run quackback billing invoices${profileFlag} to check payments. Updates can take time to appear.`
}

function billingHints(profileFlag: string): Record<string, string> {
  return {
    BILLING_NOT_UPGRADE:
      'For a change of period use billing switch. For a lower plan use billing downgrade.',
    BILLING_NOT_DOWNGRADE: `Choose a lower plan. To cancel a subscription or end a trial, run quackback billing cancel${profileFlag} --dry-run to preview the change.`,
    BILLING_ALREADY_ON_PLAN: 'This subscription already has that plan and period.',
    BILLING_USE_RESUME: `Your plan is set to end. Run quackback billing resume${profileFlag} --dry-run to review automatic renewal before changing plans.`,
    BILLING_OUT_OF_SYNC: `Run quackback billing status${profileFlag} to check the plan and renewal date. Contact support if the details do not match.`,
    BILLING_LEGACY_CHANGE_PENDING:
      'A previous plan change is still pending. Contact support before you change plans. Do not repeat the request.',
    BILLING_INTERVAL_CONFLICT: `An add-on renews separately. Run quackback billing status${profileFlag} to check your current billing period. Use that value for --period to downgrade.`,
    BILLING_CANNOT_RESUME: `Run quackback billing status${profileFlag} to check for a scheduled downgrade or cancellation.`,
    BILLING_DOWNGRADE_PENDING: `A downgrade is scheduled. Run quackback billing resume${profileFlag} --dry-run to review keeping your current plan before making other changes.`,
    BILLING_DOWNGRADE_UNAVAILABLE: `Quackback could not confirm the renewal date. Run quackback billing status${profileFlag} to check the subscription. Contact support if the date stays unavailable.`,
    BILLING_CANNOT_CANCEL:
      'Check billing status for an active subscription or an existing cancellation.',
    BILLING_DISABLED: 'Cloud billing is unavailable on this workspace.',
    BILLING_PRICE_UNAVAILABLE: 'No valid workspace price was available. Check billing plans.',
    BILLING_TRIAL_UNAVAILABLE: 'This trial is unavailable. Check billing plans and billing status.',
    BILLING_ALREADY_ON_ADDON: 'Branding removal is already enabled.',
    BILLING_NOT_ON_ADDON: 'Branding removal is not enabled.',
    BILLING_STALE: 'The subscription changed or the review expired. Review the change again.',
    BILLING_NOT_FOUND: 'Check the review ID, key and workspace. Receipts expire after one day.',
    BILLING_UNAVAILABLE: 'Check billing status and the available plans before continuing.',
    OVER_PLAN_LIMITS: 'Check billing usage. Reduce usage and review the change again.',
    OVER_FREE_LIMITS: 'Check billing usage. Reduce usage and review the change again.',
  }
}

async function billingRequest(client: Client, ...args: Parameters<Client['request']>) {
  try {
    return await client.request(...args)
  } catch (e) {
    const hints = billingHints(client.profileFlag)
    if (e instanceof Problem && e.details.serverCode && Object.hasOwn(hints, e.details.serverCode))
      throw new Problem(
        e.code,
        'Quackback could not complete this billing request.',
        e.exit,
        { ...e.details, hint: hints[e.details.serverCode] },
        e.status
      )
    throw e
  }
}

function declined(action: Action, profileFlag: string, error?: Problem): never {
  const hint =
    action === 'trial'
      ? `Check that workspace setup is complete and this trial is available. Run quackback billing status${profileFlag} and quackback billing plans${profileFlag} to check trial options.`
      : chargeActions.includes(action)
        ? `Run quackback billing status${profileFlag} to check the subscription. If a payment was due, check the payment method.`
        : `Run quackback billing status${profileFlag} to check the subscription.`
  throw new Problem(
    error?.code ?? 'billing_declined',
    'The billing request was declined.',
    error?.exit ?? 1,
    { ...error?.details, hint },
    error?.status
  )
}

function recover(id: string, client: Client): never {
  throw new Problem(
    'outcome_unknown',
    'Quackback could not confirm the result. Do not repeat the change.',
    12,
    {
      retryable: false,
      hint: `Run quackback billing review ${id}${client.profileFlag} to check the original request. ${checkPayment(client.profileFlag)}`,
    }
  )
}

const receiptFacts: Record<string, string> = {
  reviewed: 'The server has no submission recorded for this review yet.',
  declined: 'The request was declined.',
  checkout_required: 'This receipt records a checkout link. It stays the same after payment.',
  portal_ready:
    'The provider created a private billing portal link. The server returns it only once.',
  pending: 'The request is pending. Do not repeat the change.',
  unknown: 'The outcome is unknown. Do not repeat the change.',
  scheduled: 'The server scheduled this change.',
  downgraded: 'The server recorded a downgrade.',
  started: 'The trial started.',
  already_started: 'The trial had already started.',
  updated: 'The subscription changed. Payment may still be due.',
}

function receiptFact(status: string, terms: BillingReview['terms']) {
  return isTrialCancellation(status, terms)
    ? 'The trial ended. This change did not cancel billing for any separate branding add-on. Updates can take time to appear.'
    : receiptFacts[status]
}

// A change receipt and an invoice describe different outcomes. The provider
// can change the plan and leave the invoice open after a failed payment.
function receiptGuidance(
  human: string,
  status: string,
  terms: BillingReview['terms'],
  profileFlag: string
) {
  const { action } = terms.selection
  const checkStatus = `Check quackback billing status${profileFlag} for the latest subscription.`
  if (status === 'portal_ready') {
    const note =
      receiptFacts.portal_ready + ' If you need a new link, see quackback billing portal --help.'
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'checkout_required') {
    const note =
      receiptFacts.checkout_required +
      ' ' +
      checkPayment(profileFlag) +
      ' If the link is lost, confirm that you still need the change before creating a new review.'
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'declined') {
    const note =
      receiptFacts.declined +
      ` Check quackback billing status${profileFlag} before creating a new review.`
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'pending' || status === 'unknown') {
    const note = receiptFacts[status] + ' ' + checkPayment(profileFlag)
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'scheduled' && terms.effectiveAt) {
    const note = 'The downgrade was scheduled for ' + terms.effectiveAt + '. ' + checkStatus
    return { meta: { note }, human: human + '\n' + note }
  }
  if (
    (status === 'scheduled' && action === 'cancel') ||
    status === 'downgraded' ||
    status === 'started' ||
    status === 'already_started'
  ) {
    const note = receiptFact(status, terms) + ' ' + checkStatus
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'updated' && action === 'branding-remove') {
    const note = brandingChecks(profileFlag)
    return { meta: { note }, human: human + '\n' + note }
  }
  if (status === 'updated' && chargeActions.includes(action)) {
    const note =
      action === 'downgrade'
        ? `Run quackback billing invoices${profileFlag} to check for charges or credits.`
        : `Payment may still be due. Run quackback billing invoices${profileFlag} to check the payment status.`
    return { meta: { note }, human: [human, note, checkStatus].join('\n') }
  }
  return { human: human + '\n' + checkStatus }
}

function reviewGuidance(review: BillingReview, client: Client, me: Identity) {
  const expired = Date.parse(review.expiresAt) <= Date.now()
  const unavailable = me.deployment?.billing === false
  const human = summary(review, client.origin)
  if (unavailable) {
    const note = [
      receiptFact(review.status, review.terms),
      'Cloud billing data is unavailable. Wait for it to return before starting or approving a change.',
      `Then check quackback billing status${client.profileFlag} or contact support with the review ID.`,
    ]
      .filter(Boolean)
      .join(' ')
    return { meta: { note }, human: human + '\n' + note }
  }
  if (review.status !== 'reviewed')
    return receiptGuidance(human, review.status, review.terms, client.profileFlag)
  const restriction = subscriptionChangeRestriction(me.deployment)
  const next = expired
    ? `This review has expired according to this device. Check quackback billing status${client.profileFlag} before creating a new review.`
    : review.terms.impact?.issues.length
      ? 'Resolve the plan limits and create a new review.'
      : `To approve, use quackback billing apply "$REVIEW_FILE"${client.profileFlag} before it expires. Set REVIEW_FILE to the original review file. After a dry run, save a review with --out. If a submission was interrupted and you have no file, wait for expiry and check quackback billing status${client.profileFlag} before starting over.`
  const warnings =
    restriction || expired || review.terms.impact?.issues.length
      ? []
      : approvalWarnings(review.terms, client.profileFlag)
  const note = [...warnings, receiptFacts.reviewed, restriction ?? next].join(' ')
  return { meta: { note }, human: human + '\n' + note }
}

async function reconcile(client: Client, destination: Target, id: string) {
  if (!uuid.test(id)) usage('Use the review ID printed by the original billing command.')
  const review = checkedReview(
    (await billingRequest(client, '/billing/reviews/' + id)).data,
    destination
  )
  if (review.reviewId !== id) throw protocolError()
  return review
}

function hostedLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(value))
    return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

async function apply(client: Client, review: BillingReview, opts: Options): Promise<Result> {
  const { workspaceId, reviewId, revision } = review
  const { action } = review.terms.selection
  if (review.status === 'reviewed') {
    if (Date.parse(review.expiresAt) <= Date.now())
      throw new Problem('review_expired', 'Create a new review. This one expired.')
    if (review.terms.impact?.issues.length)
      throw new Problem('plan_limits', 'Resolve the limits in the review first.', 1, {
        hint: `Run quackback billing usage${client.profileFlag} before you create a new review.`,
      })
    await confirm(
      {
        action: changeLabel(review.terms),
        resource: reviewId,
        summary: summary(review, client.origin),
      },
      opts,
      client,
      approvalWarnings(review.terms, client.profileFlag)
    )
  } else if (review.status === 'pending' || review.status === 'unknown') recover(reviewId, client)
  else if (review.status === 'declined') declined(action, client.profileFlag)
  // A completed review is a receipt. Never resend a completed charge or reissue its URL.
  let value: unknown = { workspaceId, reviewId, replayed: true, status: review.status }
  if (review.status === 'reviewed') {
    try {
      value = (
        await billingRequest(client, '/billing/changes', {
          method: 'POST',
          body: { workspaceId, reviewId, revision },
        })
      ).data
    } catch (error) {
      if (error instanceof Problem && error.exit === 12) recover(reviewId, client)
      if (error instanceof Problem && error.details.serverCode === 'BILLING_DECLINED')
        declined(action, client.profileFlag, error)
      throw error
    }
  }
  if (
    !object(value) ||
    value.workspaceId !== workspaceId ||
    value.reviewId !== reviewId ||
    typeof value.replayed !== 'boolean' ||
    typeof value.status !== 'string'
  )
    recover(reviewId, client)
  if (value.status === 'declined') declined(action, client.profileFlag)
  if (!completed.includes(value.status)) recover(reviewId, client)
  const { status, replayed } = value
  const data = { workspaceId, reviewId, status, replayed }
  let human =
    'Billing ' +
    (isTrialCancellation(status, review.terms) ? 'receipt' : status.replaceAll('_', ' ')) +
    ' · ' +
    reviewId +
    (replayed ? ' (previous result)' : '')
  const link = status === 'portal_ready' || status === 'checkout_required'
  if (link && replayed)
    human += '\nUse the private link from the first result. No new link was requested.'
  if (!link || replayed)
    return { data, ...receiptGuidance(human, status, review.terms, client.profileFlag) }
  const url = hostedLink(value.url)
  if (!url) recover(reviewId, client)
  const linkMessage =
    human + '\nOpen this private link to continue. Keep it out of logs and shared messages.'
  if (opts.showUrl)
    return {
      data: { ...data, url },
      ...receiptGuidance(linkMessage + '\n' + url, status, review.terms, client.profileFlag),
    }
  const dir = join(configDir(), 'billing')
  const file = join(dir, reviewId + '.url')
  try {
    await privateDirectory(configDir())
    await privateDirectory(dir)
    await writeNew(file, url + '\n')
  } catch {
    return {
      data,
      exit: 11,
      ...receiptGuidance(human, status, review.terms, client.profileFlag),
      error: {
        code: 'link_not_saved',
        message: 'The provider created a link but the CLI could not save it privately.',
        hint: `Run quackback billing review ${reviewId}${client.profileFlag} to check the receipt. Run quackback billing status${client.profileFlag} before requesting a new link. Use a writable private configuration directory.`,
      },
    }
  }
  return {
    data: { ...data, linkFile: file },
    ...receiptGuidance(
      linkMessage +
        '\nPrivate link saved to ' +
        sanitize(file) +
        '\nDelete this file when you finish.',
      status,
      review.terms,
      client.profileFlag
    ),
  }
}

async function requestReview(selection: Selection, opts: Options): Promise<Result> {
  if (opts.showUrl && (opts.out || opts.dryRun))
    usage('Use --show-url only for an approved change.')
  if (
    !opts.out &&
    !opts.dryRun &&
    (opts.json ||
      opts.noInput ||
      process.env.CI ||
      !process.stdin.isTTY ||
      !process.stdout.isTTY ||
      !process.stderr.isTTY)
  )
    throw new Problem('confirmation_required', 'Review this change before applying it.', 3, {
      hint: 'Use --dry-run to preview the change or --out review.json to save a review. Neither option changes your subscription.',
    })
  const { client, destination, me } = await connectBilling(opts, 'write')
  const restricted = deploymentRestriction('billing ' + selection.action, me.deployment, true)
  if (restricted) throw new Problem('billing_unavailable', restricted)
  const body: BillingRequest = { workspaceId: destination.workspaceId, selection }
  let data
  try {
    data = (await billingRequest(client, '/billing/reviews', { method: 'POST', body })).data
  } catch (error) {
    if (error instanceof Problem && error.code === 'preview_unconfirmed')
      throw new Problem(
        'preview_unconfirmed',
        'The review could not be confirmed. No billing change was submitted.',
        1,
        { retryable: true }
      )
    throw error
  }
  const review = checkedReview(data, destination, selection)
  if (review.status !== 'reviewed' || Date.parse(review.expiresAt) <= Date.now())
    throw protocolError()
  if (opts.out || opts.dryRun || review.terms.impact?.issues.length) {
    const blocked = !!review.terms.impact?.issues.length
    const warnings = blocked ? [] : approvalWarnings(review.terms, client.profileFlag)
    if (opts.out) await writeJson(opts.out, { kind, version: 1, destination, review })
    return {
      data: review,
      meta: {
        applied: false,
        ...(opts.out ? { file: opts.out } : {}),
        blocked,
        note: blocked
          ? 'Resolve the plan limits and create a new review.'
          : warnings.join(' ') || undefined,
      },
      human: [
        summary(review, destination.origin),
        ...warnings,
        'No billing change submitted.',
        opts.out ? 'Private review saved to ' + sanitize(opts.out) : '',
        blocked
          ? 'Resolve the limits above and create a fresh review.'
          : opts.out
            ? `Set REVIEW_FILE to the saved file path. Run quackback billing apply "$REVIEW_FILE"${client.profileFlag} to confirm.`
            : 'Add --out <file> to save a review for approval.',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }
  return apply(client, review, opts)
}

async function applyFile(file: string, opts: Options): Promise<Result> {
  const artifact = await readArtifact(file, kind)
  const destination = artifact.destination as Target
  const saved = checkedReview(artifact.review, destination)
  if (saved.status !== 'reviewed') usage('Use the original billing review.')
  const { client, me } = await connectBilling(opts, 'write', destination, saved.reviewId)
  const current = await reconcile(client, destination, saved.reviewId)
  if (
    current.revision !== saved.revision ||
    current.expiresAt !== saved.expiresAt ||
    !isDeepStrictEqual(current.terms, saved.terms)
  )
    throw new Problem(
      'review_mismatch',
      'The saved review differs from the server. Create a new review.'
    )
  const restriction = subscriptionChangeRestriction(me.deployment)
  if (current.status === 'reviewed' && restriction)
    throw new Problem('billing_unavailable', restriction)
  return apply(client, current, opts)
}

function paymentHelp(me: Identity, portalAvailable: boolean) {
  if (!me.capabilities.billingManage)
    return 'This key can only read billing details. Ask a billing administrator to check the payment method.'
  if (!portalAvailable || deploymentRestriction('billing portal', me.deployment, true))
    return 'Check the payment method in Settings > Billing.'
  return 'For help updating the card, run quackback billing portal --help.'
}

const reads = {
  status: 'Check your plan, scheduled downgrade, renewal date, trial and seats',
  plans: 'Compare recurring prices, plan features and add-on prices',
  invoices: 'List invoice amounts and payment status without private links',
  usage: 'Compare usage against current plan limits',
}
async function read(resource: keyof typeof reads, opts: Options): Promise<Result> {
  const { client, destination, me } = await connectBilling(opts, 'read')
  const { data } = await billingRequest(
    client,
    resource === 'status' ? '/billing' : '/billing/' + resource
  )
  const meta = { workspaceId: destination.workspaceId }
  const restriction = subscriptionChangeRestriction(me.deployment)
  if (resource === 'plans') {
    if (
      !object(data) ||
      data.currency !== 'usd' ||
      !Array.isArray(data.plans) ||
      !object(data.brandingRemoval)
    )
      throw protocolError()
    const plans = data.plans.map((p) => {
      if (
        !object(p) ||
        !(p.id === 'free' || plan(p.id)) ||
        !amount(p.priceMonthlyCents) ||
        !amount(p.priceYearlyCents) ||
        (p.billedPer !== 'workspace' && p.billedPer !== 'seat') ||
        !Array.isArray(p.highlights)
      )
        throw protocolError()
      return {
        plan: p.id,
        monthly: money(p.priceMonthlyCents),
        annual: money(p.priceYearlyCents),
        per: p.billedPer,
      }
    })
    const addon = data.brandingRemoval
    if (!amount(addon.monthlyCents) || !amount(addon.annualCents)) throw protocolError()
    return {
      data,
      meta,
      human: [
        table(plans, ['plan', 'monthly', 'annual', 'per']),
        'Branding removal  ' +
          money(addon.monthlyCents) +
          ' / month or ' +
          money(addon.annualCents) +
          ' / year',
        'Annual prices cover a full year. Use --json for features and trial history.',
        restriction ??
          `Preview with quackback billing upgrade business${client.profileFlag} --period annual --dry-run to see the price.`,
      ].join('\n'),
    }
  }
  if (resource === 'status') {
    if (!object(data) || !(data.plan === 'free' || plan(data.plan)) || !object(data.seats))
      throw protocolError()
    const pending = pendingDowngrade(data.scheduledDowngrade, data.plan)
    const next = pending
      ? (restriction ??
        (me.capabilities.billingManage && data.canManageBilling
          ? `To keep your current plan, review quackback billing resume${client.profileFlag} --dry-run before renewal.`
          : 'Ask a billing administrator to cancel the scheduled downgrade if you want to keep the current plan.'))
      : undefined
    const overdue =
      data.status === 'past_due'
        ? `Payment is overdue. Run quackback billing invoices${client.profileFlag} to check for open invoices. ` +
          paymentHelp(me, data.canManageBilling === true)
        : undefined
    const note = [overdue, next].filter(Boolean).join(' ')
    return {
      data,
      meta: note ? { ...meta, note } : meta,
      human: [
        destination.origin + ' · ' + destination.workspaceId,
        'Plan     ' +
          [data.planName, data.billingPeriod, data.status]
            .filter(Boolean)
            .map(sanitize)
            .join(' · '),
        data.trialActive ? 'Trial ends ' + sanitize(data.trialExpiresAt) : '',
        data.cancellationAt
          ? 'Ends     ' + sanitize(data.cancellationAt)
          : data.renewalAt
            ? 'Renewal  ' + sanitize(data.renewalAt)
            : '',
        pending ? pendingLine(pending) : '',
        'Seats    ' +
          sanitize(data.seats.used) +
          ' / ' +
          (data.seats.limit == null ? 'unlimited' : sanitize(data.seats.limit)) +
          ' (' +
          sanitize(data.seats.pending) +
          ' pending)',
        'Branding removal  ' + (data.hideBranding ? 'enabled' : 'disabled'),
        note ||
          `Use quackback billing plans${client.profileFlag} or quackback billing usage${client.profileFlag} for details.`,
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }
  if (!Array.isArray(data)) throw protocolError()
  if (resource === 'invoices') {
    const invoices = data.map((row) => {
      if (
        !object(row) ||
        typeof row.id !== 'string' ||
        typeof row.createdAt !== 'string' ||
        typeof row.status !== 'string' ||
        typeof row.currency !== 'string' ||
        typeof row.amountCents !== 'number' ||
        !Number.isSafeInteger(row.amountCents)
      )
        throw protocolError()
      const { id, number, createdAt, status, currency, amountCents } = row
      if (!(number === null || typeof number === 'string')) throw protocolError()
      return { id, number, createdAt, status, currency, amountCents }
    })
    // An open invoice can arrive before the subscription changes to past_due.
    // Never infer a failed payment or a credit from the amount alone.
    const notes: string[] = []
    if (invoices.some((invoice) => invoice.status === 'open'))
      notes.push(
        'Check open invoices in Settings > Billing. ' +
          paymentHelp(me, me.deployment?.canManageBilling === true)
      )
    else if (invoices.some((invoice) => !['paid', 'void'].includes(invoice.status)))
      notes.push('Check the full invoice in Settings > Billing to confirm the payment status.')
    if (invoices.some((invoice) => invoice.amountCents === 0))
      notes.push(
        'For a zero amount, open the full invoice in Settings > Billing to check for credits.'
      )
    const note = notes.join(' ')
    return {
      data: invoices,
      meta: note ? { ...meta, note } : meta,
      human: invoices.length
        ? table(
            invoices.map((i) => ({
              invoice: i.number ?? i.id,
              date: i.createdAt.slice(0, 10),
              status: i.status,
              amount: (i.amountCents / 100).toFixed(2) + ' ' + i.currency.toUpperCase(),
            })),
            ['invoice', 'date', 'status', 'amount']
          ) + (note ? '\n' + note : '')
        : 'No invoices.',
    }
  }
  if (
    !data.every(
      (row) =>
        object(row) &&
        typeof row.label === 'string' &&
        amount(row.used) &&
        (row.limit === null || amount(row.limit))
    )
  )
    throw protocolError()
  return {
    data,
    meta,
    human: data.length ? table(data, ['label', 'used', 'limit']) : 'No metered limits.',
  }
}

function approvalGuidance(action: Action): string {
  const warning = missingTerms(action)
  if (action === 'cancel')
    return (
      ' If you cancel an active trial, the preview says "' +
      trialCancellationWarning +
      '" For other cancellations, run quackback billing status after approval to check the plan and any scheduled end date.'
    )
  if (warning) return ' ' + warning
  if (action === 'downgrade')
    return ' A scheduled downgrade starts at the next renewal. Scheduling creates no charge or credit. Check the start date in the review (data.terms.effectiveAt in JSON). Without a start date, approval may charge your saved payment method immediately or require checkout.'
  if (action === 'resume')
    return ' Check the renewal date and recurring price before you approve automatic renewal.'
  return chargeActions.includes(action)
    ? ' Approval may charge your saved payment method immediately or require checkout.'
    : ''
}

const showUrl: ['--show-url', string] = [
  '--show-url',
  'Print a private checkout or portal link once. By default, the CLI saves the link in the billing folder under your Quackback configuration directory and prints the file path.',
]
const withPlan = [...planChanges, 'trial']
const withPeriod = [...planChanges, 'branding']
export function billingCommands(): Spec[] {
  const specs: Spec[] = (Object.keys(reads) as (keyof typeof reads)[]).map((resource) => ({
    path: 'billing ' + resource,
    description: reads[resource],
    scope: 'read:billing',
    permission,
    effect: 'read',
    example: 'quackback billing ' + resource,
    keywords:
      'cloud subscription pricing quota spend' + (resource === 'status' ? ' check current' : ''),
    run: (_, opts) => read(resource, opts),
  }))
  for (const action of Object.keys(actions) as Action[]) {
    const options: NonNullable<Spec['options']> = []
    if (withPeriod.includes(action))
      options.push(['--period <period>', 'Required. Choose monthly or annual'])
    if (withPeriod.includes(action) && action !== 'branding')
      options.push(['--branding-removal', 'Include the paid branding removal add-on'])
    if (action === 'portal')
      options.push([
        '--flow <flow>',
        'Required. Choose card for payment method or details for billing address',
      ])
    options.push(
      ['--dry-run', 'Create a server review. It expires after 10 minutes.'],
      [
        '--out <file>',
        'Save the server review to a new private file. The review expires after 10 minutes.',
      ],
      showUrl
    )
    const id = action === 'downgrade' ? 'pro' : 'business'
    specs.push({
      path: 'billing ' + action,
      args: withPlan.includes(action) ? '<plan>' : undefined,
      argumentHint: withPlan.includes(action)
        ? 'Run quackback billing plans to compare plans and prices.'
        : undefined,
      description:
        (action === 'cancel' ? 'Cancel a subscription or end a trial' : actions[action]) +
        '. Use --dry-run to preview or --out to save a review. Neither option changes your subscription. Without either option, the CLI asks for approval in a terminal. In CI, with --json, with --no-input or with a pipe, it exits with code 3 and makes no change.' +
        approvalGuidance(action),
      effect: 'write',
      permission,
      scope: 'write:billing',
      options,
      keywords: 'subscription plan payment cost checkout cloud trial renewal billing invoice card',
      example: [
        'quackback billing',
        action,
        withPlan.includes(action) ? id : '',
        withPeriod.includes(action) ? '--period monthly' : '',
        action === 'portal' ? '--flow card' : '',
        '--dry-run',
      ]
        .filter(Boolean)
        .join(' '),
      run: ([id], opts) => requestReview(select(action, id, opts), opts),
    })
  }
  return [
    ...specs,
    {
      path: 'billing review',
      args: '<review-id>',
      description: 'Check a review or recover an interrupted change using the same key',
      effect: 'read',
      permission,
      scope: 'write:billing',
      example: 'quackback billing review 12345678-1234-4123-8123-123456789abc',
      run: async ([id], opts) => {
        if (!uuid.test(id!)) usage('Supply a billing review UUID.')
        const { client, destination, me } = await connectBilling(opts, 'review')
        const review = await reconcile(client, destination, id!)
        return { data: review, ...reviewGuidance(review, client, me) }
      },
    },
    {
      path: 'billing apply',
      args: '<file>',
      description: 'Approve one reviewed billing change. May charge a saved payment method.',
      effect: 'write',
      permission,
      scope: 'write:billing',
      options: [yesOption, showUrl],
      example: 'quackback billing apply review.json',
      run: ([file], opts) => applyFile(file!, opts),
    },
  ]
}
