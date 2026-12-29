import { interactive } from '../prompt'
import type { Spec } from '../registry'
import { object, Problem, sanitize, table, usage, type Options, type Result } from '../result'
import { protocolError, type Client } from './client'
import { deploymentRestriction, type Identity } from './hosting'
import { openBrowser } from './login'
import { target } from './plans'
import { previewWorkspace } from './preview'

const plan = (s: unknown): s is 'pro' | 'business' | 'enterprise' =>
  s === 'pro' || s === 'business' || s === 'enterprise'
const period = (s: unknown): s is 'monthly' | 'annual' => s === 'monthly' || s === 'annual'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const money = (n: number) => 'US$' + (n / 100).toFixed(2)
type PendingDowngrade = {
  planId: 'pro' | 'business'
  billingPeriod: 'monthly' | 'annual'
  effectiveAt: string
  brandingRemoval: boolean
  revision: string
}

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

async function connectBilling(opts: Options) {
  const result = await target(opts)
  const { me } = result
  const restriction = deploymentRestriction('billing status', me.deployment)
  if (restriction) throw new Problem('billing_unavailable', restriction)
  if (me.keyKind !== 'personal' || !me.scopePrincipalId || !me.capabilities.billingRead)
    throw new Problem(
      'billing_access_required',
      'Billing requires a personal key with read:billing and a teammate with billing.manage.',
      1,
      {
        hint: `Run quackback auth status${result.client.profileFlag} to check the active key. Grant billing access explicitly when creating a personal key in your account settings.`,
      }
    )
  return result
}

const hints: Record<string, string> = {
  BILLING_DISABLED: 'Cloud billing is unavailable on this workspace.',
  BILLING_PRICE_UNAVAILABLE: 'No valid workspace price was available. Check billing plans.',
  BILLING_UNAVAILABLE: 'Check billing status and the available plans before continuing.',
}

async function billingRequest(client: Client, path: string) {
  try {
    return await client.request(path)
  } catch (e) {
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

function paymentHelp(me: Identity, available: boolean, profileFlag: string) {
  if (!me.capabilities.billingManage)
    return 'This key can only read billing details. Ask a billing administrator to check the payment method.'
  if (!available || !me.deployment?.canManageBilling)
    return 'Check the payment method in Settings > Billing.'
  return `Run quackback billing open${profileFlag} to check the payment method.`
}

const reads = {
  status: 'Check your plan, scheduled downgrade, renewal date, trial and seats',
  plans: 'Compare recurring prices, plan features and add-on prices',
  invoices: 'List invoice amounts and payment status without private links',
  usage: 'Compare usage against current plan limits',
}
async function read(resource: keyof typeof reads, opts: Options): Promise<Result> {
  const { client, destination, me } = await connectBilling(opts)
  const { data } = await billingRequest(
    client,
    resource === 'status' ? '/billing' : '/billing/' + resource
  )
  const meta = { workspaceId: destination.workspaceId }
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
        `Run quackback billing open${client.profileFlag} to open Plan & billing.`,
      ].join('\n'),
    }
  }
  if (resource === 'status') {
    if (!object(data) || !(data.plan === 'free' || plan(data.plan)) || !object(data.seats))
      throw protocolError()
    const pending = pendingDowngrade(data.scheduledDowngrade, data.plan)
    const next = pending
      ? me.capabilities.billingManage && data.canManageBilling
        ? `Run quackback billing open${client.profileFlag} to review the scheduled downgrade.`
        : 'Ask a billing administrator to cancel the scheduled downgrade if you want to keep the current plan.'
      : undefined
    const overdue =
      data.status === 'past_due'
        ? `Payment is overdue. Run quackback billing invoices${client.profileFlag} to check for open invoices. ` +
          paymentHelp(me, data.canManageBilling === true, client.profileFlag)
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
        'Check open invoices in Settings > Billing. ' + paymentHelp(me, true, client.profileFlag)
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

export function billingCommands(): Spec[] {
  const specs: Spec[] = (Object.keys(reads) as (keyof typeof reads)[]).map((resource) => ({
    path: 'billing ' + resource,
    description: reads[resource],
    scope: 'read:billing',
    permission: 'billing.manage (personal key only)',
    effect: 'read',
    example: 'quackback billing ' + resource,
    keywords:
      'cloud subscription pricing quota spend' + (resource === 'status' ? ' check current' : ''),
    run: (_, opts) => read(resource, opts),
  }))
  specs.push({
    path: 'billing open',
    description:
      'Print the Plan & billing URL and open it in an interactive terminal unless using --json',
    effect: 'offline',
    fields: ['url'],
    example: 'quackback billing open',
    async run(_, opts) {
      const workspace = await previewWorkspace(opts)
      if (!workspace)
        usage('Select a saved workspace or set QUACKBACK_URL to the workspace origin.')
      const url = workspace.origin + '/admin/settings/billing'
      if (interactive(opts)) openBrowser(url)
      return { data: { url }, human: url }
    },
  })
  return specs
}
