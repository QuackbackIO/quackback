import { z } from 'zod'
export const companyInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  domain: z.string().max(255).nullable().optional(),
  externalId: z.string().max(255).nullable().optional(),
  plan: z.string().max(100).nullable().optional(),
  mrrCents: z.number().int().min(-2147483648).max(2147483647).nullable().optional(),
  size: z.string().max(100).nullable().optional(),
  website: z.string().max(255).nullable().optional(),
  industry: z.string().max(100).nullable().optional(),
  customAttributes: z.record(z.string(), z.unknown()).optional(),
})
export const updateCompanySchema = companyInputSchema.partial().extend({ id: z.string() })
export const qualifyCompanySchema = companyInputSchema.pick({
  name: true,
  size: true,
  website: true,
  industry: true,
})
