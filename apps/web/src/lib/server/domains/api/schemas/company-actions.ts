import { resource } from './resource'
import {
  newCompany,
  editCompany,
  companyLink,
  qualify,
  newAttribute,
  editAttribute,
} from '../company-actions-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
import { CompanySchema } from './companies'
const deleted = z.object({ id, deleted: z.literal(true) })
const attribute = z.object({
  id,
  key: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  type: z.string(),
  currencyCode: z.string().nullable(),
  externalKey: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

resource('/companies', 'Companies', {
  post: { summary: 'Create a company', body: newCompany, created: true, data: CompanySchema },
})
resource('/companies/{companyId}', 'Companies', {
  patch: { summary: 'Update a company profile', body: editCompany, data: CompanySchema },
  delete: { summary: 'Delete a company and unlink its members', data: deleted },
})
resource('/companies/{companyId}/members', 'Companies', {
  get: {
    summary: 'List company members',
    description: 'Requires read:feedback and all corresponding workspace permissions.',
    data: z.array(
      z.object({
        principalId: id,
        displayName: z.string().nullable(),
        email: z.string().nullable(),
        avatarUrl: z.string().nullable(),
        type: z.string(),
        createdAt: z.string(),
      })
    ),
  },
})
resource('/companies/{companyId}/activity', 'Companies', {
  get: {
    summary: 'Count visible conversations and tickets for a company',
    description: 'Requires read:feedback + read:chat and all corresponding workspace permissions.',
    data: z.object({ conversations: z.number(), tickets: z.number() }),
  },
})
resource('/users/{principalId}/company', 'Users', {
  get: {
    summary: 'Get the company linked to a person',
    data: z.object({ principalId: id, company: CompanySchema.nullable() }),
  },
  put: {
    summary: 'Link a person to a company, replacing any existing link',
    body: companyLink,
    data: z.object({ principalId: id, companyId: id }),
  },
  delete: {
    summary: 'Detach a person from their company',
    data: z.object({ principalId: id, companyId: z.null() }),
  },
})
resource('/users/{principalId}/company/qualify', 'Users', {
  post: {
    summary: 'Match or create a company by name and attach a person',
    description:
      'Names match case-insensitively. Supplied qualification fields update the shared company profile.',
    body: qualify,
    data: CompanySchema,
  },
})
resource('/user-attributes', 'Users', {
  get: { summary: 'List user attribute definitions', data: z.array(attribute) },
  post: {
    summary: 'Create user attribute definition',
    body: newAttribute,
    created: true,
    data: attribute,
  },
})
resource('/user-attributes/{userAttributeId}', 'Users', {
  patch: { summary: 'Edit user attribute definition', body: editAttribute, data: attribute },
  delete: { summary: 'Delete user attribute definition', data: deleted },
})
resource('/company-attributes', 'Companies', {
  get: { summary: 'List company attribute definitions', data: z.array(attribute) },
  post: {
    summary: 'Create company attribute definition',
    body: newAttribute,
    created: true,
    data: attribute,
  },
})
resource('/company-attributes/{companyAttributeId}', 'Companies', {
  patch: { summary: 'Edit company attribute definition', body: editAttribute, data: attribute },
  delete: { summary: 'Delete company attribute definition', data: deleted },
})
