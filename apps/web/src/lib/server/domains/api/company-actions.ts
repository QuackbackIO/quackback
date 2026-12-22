import type { z } from 'zod'
import type { CompanyAttributeId, UserAttributeId, CompanyId } from '@quackback/ids'
import { person } from './person'
import * as companies from '../companies/company.service'
import { updateCompanyAttribute, deleteCompanyAttribute } from '../company-attributes'
import { updateUserAttribute, deleteUserAttribute } from '../user-attributes/user-attribute.service'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import { serializeCompany } from './company-serialize'
import type {
  editCompany,
  newCompany,
  companyLink,
  qualify,
  editAttribute,
} from './company-actions-contract'

export { listUserAttributes, createUserAttribute } from '../user-attributes/user-attribute.service'
export { listCompanyAttributes, createCompanyAttribute } from '../company-attributes'
const id = (value: string) => parseTypeId<CompanyId>(value, 'company', 'company ID')

async function full(companyId: CompanyId) {
  return serializeCompany(await companies.getCompanyWithMemberCount(companyId))
}
export async function create(input: z.infer<typeof newCompany>) {
  const row = await companies.createCompany({ ...input, source: 'api' })
  return full(row.id)
}
export async function update(value: string, input: z.infer<typeof editCompany>) {
  const row = await companies.updateCompany(id(value), input)
  return full(row.id)
}
export async function remove(value: string) {
  await companies.deleteCompany(id(value))
  return { id: value, deleted: true }
}
export async function members(value: string) {
  const row = await companies.getCompany(id(value))
  return companies.listMembers(row.id)
}
export async function activity(auth: ApiAuthContext, value: string) {
  const row = await companies.getCompany(id(value))
  return companies.getActivityCounts(row.id, serviceActorFromApiAuth(auth))
}
export async function getForUser(value: string) {
  const principalId = await person(value)
  const company = await companies.getForPrincipal(principalId)
  return { principalId, company: company ? await full(company.id) : null }
}
export async function attach(value: string, input: z.infer<typeof companyLink>) {
  const principalId = await person(value)
  const companyId = id(input.companyId)
  await companies.attachPrincipal(companyId, principalId)
  return { principalId, companyId }
}
export async function detach(value: string) {
  const principalId = await person(value)
  await companies.detachPrincipal(principalId)
  return { principalId, companyId: null }
}
export async function qualifyUser(value: string, input: z.infer<typeof qualify>) {
  const row = await companies.qualifyCompany({ ...input, principalId: await person(value) })
  return full(row.id)
}
const companyAttr = (value: string) =>
  parseTypeId<CompanyAttributeId>(value, 'company_attr', 'company attribute ID')
const userAttr = (value: string) =>
  parseTypeId<UserAttributeId>(value, 'user_attr', 'user attribute ID')
export const editCompanyAttribute = (value: string, input: z.infer<typeof editAttribute>) =>
  updateCompanyAttribute(companyAttr(value), input)
export const editUserAttribute = (value: string, input: z.infer<typeof editAttribute>) =>
  updateUserAttribute(userAttr(value), input)
export async function removeCompanyAttribute(value: string) {
  await deleteCompanyAttribute(companyAttr(value))
  return { id: value, deleted: true }
}
export async function removeUserAttribute(value: string) {
  await deleteUserAttribute(userAttr(value))
  return { id: value, deleted: true }
}
