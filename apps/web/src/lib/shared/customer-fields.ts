import { z } from 'zod'
import { PERMISSIONS } from './permissions'

export const customerFieldPermissions = [
  PERMISSIONS.PEOPLE_MANAGE,
  PERMISSIONS.USER_ATTRIBUTE_MANAGE,
  PERMISSIONS.COMPANY_MANAGE,
  PERMISSIONS.USER_ATTRIBUTE_VIEW,
  PERMISSIONS.COMPANY_VIEW,
] as const

export const customerFieldInput = z.object({
  matchBy: z.enum(['email', 'company_id']),
  fields: z
    .array(
      z.object({
        external: z.string().min(1).max(128),
        target: z.enum(['user', 'company']),
        attributeKey: z
          .string()
          .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
          .refine((k) => !Object.hasOwn(Object.prototype, k) && k !== 'prototype'),
        enabled: z.boolean(),
      })
    )
    .max(24),
})
export const storedCustomerFields = customerFieldInput.extend({
  lastSyncedAt: z.string().datetime().optional(),
  lastStartedAt: z.string().datetime().optional(),
  runId: z.string().uuid().optional(),
})
export type FieldSyncInput = z.infer<typeof customerFieldInput>
export type FieldSync = z.infer<typeof storedCustomerFields>
export type CustomerField = FieldSync['fields'][number]

/** The field ids are API keys, not translated labels. Never enumerate private
 * CRM properties or put arbitrary provider response data in the settings. */
type SourceField = Pick<CustomerField, 'external' | 'target' | 'attributeKey'>
const person = (external: string, attributeKey: string): SourceField => ({
  external,
  target: 'user',
  attributeKey,
})
const company = (external: string, attributeKey: string): SourceField => ({
  external,
  target: 'company',
  attributeKey,
})
const sources: Record<string, SourceField[]> = {
  stripe: [
    person('id', 'stripe_id'),
    person('currency', 'stripe_currency'),
    person('metadata.subscription', 'stripe_subscription'),
    company('metadata.plan', 'plan'),
    company('metadata.mrr_cents', 'mrrCents'),
  ],
  hubspot: [
    person('lifecyclestage', 'hubspot_lifecycle'),
    person('jobtitle', 'hubspot_job_title'),
    company('industry', 'industry'),
    company('numemployees', 'size'),
    company('website', 'website'),
  ],
  salesforce: [
    person('Id', 'salesforce_id'),
    person('Title', 'salesforce_title'),
    company('Account.Industry', 'industry'),
    company('Account.NumberOfEmployees', 'size'),
    company('Account.Website', 'website'),
  ],
  intercom: [
    person('id', 'intercom_id'),
    person('role', 'intercom_role'),
    person('last_seen_at', 'intercom_last_seen'),
    company('custom_attributes.plan', 'plan'),
  ],
  zendesk: [
    person('id', 'zendesk_id'),
    person('locale', 'zendesk_locale'),
    person('tags', 'zendesk_tags'),
    company('organization_id', 'zendesk_organization_id'),
  ],
  freshdesk: [
    person('id', 'freshdesk_id'),
    person('job_title', 'freshdesk_job_title'),
    person('tags', 'freshdesk_tags'),
    company('company_id', 'freshdesk_company_id'),
  ],
}

export function customerFields(provider: string): readonly SourceField[] {
  return Object.hasOwn(sources, provider) ? sources[provider] : []
}
export function fieldDefaults(provider: string, saved?: FieldSync): FieldSyncInput {
  return {
    matchBy: saved?.matchBy ?? 'email',
    fields: customerFields(provider).map(
      (source) =>
        saved?.fields.find((f) => f.external === source.external && f.target === source.target) ?? {
          ...source,
          enabled: false,
        }
    ),
  }
}

export const companyColumns = ['plan', 'mrrCents', 'size', 'industry', 'website'] as const
export function isCompanyColumn(key: string): key is (typeof companyColumns)[number] {
  return companyColumns.some((k) => k === key)
}
