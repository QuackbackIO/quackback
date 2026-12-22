import { z } from 'zod'
import { companyInputSchema } from '../companies/company-input'
import {
  createAttributeDefinitionSchema,
  updateAttributeDefinitionSchema,
} from '../attribute-definitions/inputs'
export {
  companyInputSchema as newCompany,
  qualifyCompanySchema as qualify,
} from '../companies/company-input'
export const editCompany = companyInputSchema
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'Specify at least one field')
export const newAttribute = createAttributeDefinitionSchema.strict()
export const editAttribute = updateAttributeDefinitionSchema
  .omit({ id: true })
  .strict()
  .refine((p) => Object.keys(p).length > 0, 'Specify at least one field')
export const companyLink = z.strictObject({ companyId: z.string() })
