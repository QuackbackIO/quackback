import { z } from 'zod'
import { PORTAL_SECTIONS } from '@/lib/shared/section-domains'
export const domainName = z.strictObject({ name: z.string().trim().min(1).max(253) })
export const sectionInput = z.strictObject({ section: z.enum(PORTAL_SECTIONS) })
export const sectionHost = sectionInput.extend({
  hostname: z.string().trim().min(1).max(253).nullable(),
})
