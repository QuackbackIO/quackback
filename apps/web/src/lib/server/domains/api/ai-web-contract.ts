import { z } from 'zod'
import { assistantAvailabilitySchema } from '@/lib/shared/assistant/availability'
const availability = assistantAvailabilitySchema.strict()
const globs = z.array(z.string().min(1).max(500)).max(50)
export const addWebsiteBody = z
  .strictObject({
    url: z
      .url({ protocol: /^https?$/ })
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value)
          return !url.username && !url.password
        } catch {
          return false
        }
      })
      .describe('Public HTTP(S) page. Never supply credentials or private URLs.'),
    crawl: z
      .boolean()
      .optional()
      .describe('Also follow same-origin links. Defaults to this page only.'),
    includePaths: globs.optional(),
    excludePaths: globs.optional(),
    maxPages: z.number().int().min(1).max(100).optional(),
    availability: availability.optional().describe('Defaults to the AI assistants you manage.'),
  })
  .refine(
    (v) => v.crawl || (!v.includePaths && !v.excludePaths && v.maxPages === undefined),
    'Use crawl=true with path filters or a page limit.'
  )
export const pageQuery = z.strictObject({
  websiteId: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
export const pageToggle = z.strictObject({ enabled: z.boolean() })
export const changeAvailability = z.strictObject({ availability })
export const noticeChoice = z.strictObject({ notice: z.string().regex(/^[a-f0-9]{64}$/) })
