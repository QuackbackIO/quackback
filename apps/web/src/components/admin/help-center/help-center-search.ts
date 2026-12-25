import { z } from 'zod'
import { ARTICLE_LANGUAGE_FILTERS } from '@/lib/shared/schemas/help-center'

/** The admin help center's URL search params, shared by its route and loader. */
export const helpCenterSearchSchema = z.object({
  status: z.enum(['draft', 'published']).optional().catch(undefined),
  category: z.string().optional(),
  search: z.string().optional(),
  sort: z.enum(['newest', 'oldest']).optional().catch(undefined),
  deleted: z.boolean().optional().catch(undefined),
  performance: z.boolean().optional().catch(undefined),
  /** Articles with a language to review (`needs_update` in older links), or one missing. */
  languages: z
    .enum([...ARTICLE_LANGUAGE_FILTERS, 'needs_update'])
    .transform((filter) => (filter === 'needs_update' ? 'to_review' : filter))
    .optional()
    .catch(undefined),
  /** The one language `languages` is about. */
  language: z.string().optional().catch(undefined),
})
