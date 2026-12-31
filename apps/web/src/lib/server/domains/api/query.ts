import type { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'

/** Reject ambiguous filters and malformed bounds before querying a domain. */
export function validatedQuery<T>(url: URL, schema: z.ZodType<T>) {
  const fields: Record<string, string> = Object.create(null)
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(fields, key))
      throw new ValidationError('VALIDATION_ERROR', 'Duplicate query parameter')
    fields[key] = value
  }
  const result = schema.safeParse(fields)
  if (!result.success) throw new ValidationError('VALIDATION_ERROR', 'Invalid query parameters')
  return result.data
}
