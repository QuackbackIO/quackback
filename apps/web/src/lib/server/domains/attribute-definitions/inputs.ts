import { z } from 'zod'
/** Attribute value type + ISO-4217 selectors shared by the user/company fn schemas. */
export const AttributeTypeSchema = z.enum(['string', 'number', 'boolean', 'date', 'currency'])

export const CurrencyCodeSchema = z.enum([
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CAD',
  'AUD',
  'CHF',
  'CNY',
  'INR',
  'BRL',
])

export const attributeDefinitionIdSchema = z.object({
  id: z.string().min(1),
})

export const createAttributeDefinitionSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(128),
  description: z.string().max(512).optional(),
  type: AttributeTypeSchema,
  currencyCode: CurrencyCodeSchema.optional(),
  externalKey: z.string().max(256).optional().nullable(),
})

export const updateAttributeDefinitionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(128).optional(),
  description: z.string().max(512).optional().nullable(),
  type: AttributeTypeSchema.optional(),
  currencyCode: CurrencyCodeSchema.optional().nullable(),
  externalKey: z.string().max(256).optional().nullable(),
})
