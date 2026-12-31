import {
  and,
  companies,
  eq,
  principal,
  sql,
  user,
  userAttributeDefinitions,
  companyAttributeDefinitions,
} from '@/lib/server/db'
import { updateCompany } from '@/lib/server/domains/companies/company.service'
import type { UpdateCompanyInput } from '@/lib/server/domains/companies/company.types'
import { notTestPrincipal } from '@/lib/server/test-data'
import { coerceAttributeValue } from '@/lib/shared/coerce-attribute-value'
import { isCompanyColumn, type FieldSync } from '@/lib/shared/customer-fields'
import { realEmail } from '@/lib/shared/anonymous-email'
import type { CustomerRecord } from '../customer-page'
import { mergeUserAttributes } from '../user-sync-handler'
import type { SyncTransaction } from './ledger'

type RecordValues = Record<string, unknown>
function parseMetadata(metadata: string | null): RecordValues | null {
  if (!metadata) return {}
  try {
    const values = JSON.parse(metadata)
    return values && typeof values === 'object' && !Array.isArray(values) ? values : null
  } catch {
    return null
  }
}
function fieldSources(values: RecordValues): RecordValues {
  const previous = values._fieldSources
  return previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...previous } : {}
}

function applyColumn(patch: UpdateCompanyInput, key: string, value: unknown) {
  if (!isCompanyColumn(key)) return false
  if (key === 'mrrCents') {
    if (!/^\d+$/.test(String(value)) || Number(value) > 2147483647) return false
    patch.mrrCents = Number(value)
  } else {
    const text = String(value).trim()
    if (key === 'website' && !/^https?:\/\//i.test(text)) return false
    patch[key] = text
  }
  return true
}

/** The rows are locked during the local commit, after the provider GET.
 * Company id can identify a company, never a specific person. A person's
 * email must still match and their existing company must agree. */
async function match(tx: SyncTransaction, record: CustomerRecord, matchBy: FieldSync['matchBy']) {
  const email =
    typeof record.email === 'string' ? realEmail(record.email.trim())?.toLowerCase() : undefined
  const companyId = typeof record.companyId === 'string' ? record.companyId.trim() : undefined
  if (matchBy === 'company_id' && !companyId) return null
  // A billing account without an email may update a single account by
  // explicit external id. It may never write any user fields.
  if (matchBy === 'company_id' && companyId && !record.email) {
    const accounts = await tx
      .select()
      .from(companies)
      .where(eq(companies.externalId, companyId))
      .limit(2)
      .for('update')
    return accounts.length === 1 ? { company: accounts[0], email: null, metadata: null } : null
  }
  if (!email || !email.includes('@')) return null

  const people = await tx
    .select({
      email: user.email,
      metadata: user.metadata,
      companyId: principal.companyId,
      type: principal.type,
      anonymous: user.isAnonymous,
    })
    .from(user)
    .innerJoin(principal, eq(user.id, principal.userId))
    .where(and(sql`lower(${user.email})=${email}`, notTestPrincipal(principal.id)))
    .limit(2)
    .for('update')
  const person = people[0]
  if (people.length !== 1 || !person.email || person.type !== 'user' || person.anonymous)
    return null

  const domain = email.slice(email.lastIndexOf('@') + 1)
  const accounts = await tx
    .select()
    .from(companies)
    .where(
      matchBy === 'company_id'
        ? eq(companies.externalId, companyId!)
        : sql`lower(${companies.domain})=${domain}`
    )
    .limit(2)
    .for('update')
  const company = accounts[0]
  if (accounts.length > 1 || (company && person.companyId && person.companyId !== company.id))
    return null
  if (matchBy === 'company_id' && (!company || person.companyId !== company.id)) return null
  return { email: person.email, metadata: person.metadata, company }
}

export async function mergeCustomerPage(
  tx: SyncTransaction,
  provider: string,
  settings: FieldSync,
  records: CustomerRecord[]
) {
  const users = await tx.select().from(userAttributeDefinitions).for('share')
  const accounts = await tx.select().from(companyAttributeDefinitions).for('share')
  const mapped = settings.fields.filter((field) => field.enabled)
  const counts = { synced: 0, skipped: 0 }
  // A provider can return several contacts with the same email. Never choose
  // a winner from a set of ambiguous contacts.
  const seen = new Set<string>(),
    duplicates = new Set<string>()
  for (const record of records) {
    if (typeof record.email !== 'string') continue
    const email = record.email.trim().toLowerCase()
    if (seen.has(email)) duplicates.add(email)
    seen.add(email)
  }
  for (const record of records) {
    const target = await match(tx, record, settings.matchBy)
    if (!target || (target.email && duplicates.has(target.email.toLowerCase()))) {
      counts.skipped++
      continue
    }
    const { company, metadata, email } = target
    const personValues = parseMetadata(metadata)
    if (!personValues) {
      counts.skipped++
      continue
    }
    const companyValues = company?.customAttributes ?? {}
    const userSources = fieldSources(personValues),
      companySources = fieldSources(companyValues)
    const userPatch: RecordValues = {},
      companyPatch: UpdateCompanyInput = { source: 'api' }
    const attributes = { ...companyValues }
    let personMatched = false,
      companyMatched = false
    for (const field of mapped) {
      const { attributeKey: key, external } = field
      const raw = record.values[external]
      if (
        (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') ||
        !String(raw).trim() ||
        String(raw).length > 2048
      )
        continue
      if ((field.target === 'company' && !company) || (field.target === 'user' && !email)) continue
      if (field.target === 'company' && isCompanyColumn(key)) {
        if (!applyColumn(companyPatch, key, raw)) continue
      } else {
        const definition = (field.target === 'user' ? users : accounts).find((d) => d.key === key)
        if (!definition) continue
        const value = coerceAttributeValue(raw, definition.type)
        if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) continue
        if (field.target === 'user') userPatch[key] = value
        else attributes[key] = value
      }
      if (field.target === 'user') {
        userSources[key] = provider
        personMatched = true
      } else {
        companySources[key] = provider
        companyMatched = true
      }
    }
    // Targets are already validated/coerced against the selected definitions.
    // Re-matching by externalKey here would silently redirect custom mappings.
    if (
      email &&
      personMatched &&
      Object.keys(userPatch).some(
        (k) => personValues[k] !== userPatch[k] || fieldSources(personValues)[k] !== provider
      )
    ) {
      await mergeUserAttributes(email, {}, { ...userPatch, _fieldSources: userSources }, tx)
    }
    if (companyMatched && company) {
      companyPatch.customAttributes = { ...attributes, _fieldSources: companySources }
      if (
        Object.entries(companyPatch).some(
          ([k, v]) => JSON.stringify(company[k as keyof typeof company]) !== JSON.stringify(v)
        )
      ) {
        await updateCompany(company.id, companyPatch, tx)
      }
    }
    if (companyMatched || personMatched) counts.synced++
    else counts.skipped++
  }
  return counts
}
