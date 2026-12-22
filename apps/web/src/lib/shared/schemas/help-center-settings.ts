/**
 * Zod schemas for the help center's settings. They are apart from
 * `help-center.ts`, which is in every page's bundle.
 */
import { z } from 'zod'
import { SUPPORTED_LOCALES } from '../i18n'
import { isSafeCallbackUrl } from '../routing'

/**
 * A header link URL: an absolute http(s) URL or a root-relative path. A
 * protocol-relative URL (`//host`, `/\host`) starts with / but leaves the
 * site, so it is refused.
 */
export const helpCenterHeaderLinkUrl = z
  .string()
  .min(1)
  .max(500)
  .refine((v) => isSafeCallbackUrl(v) || /^https?:\/\//i.test(v), {
    message: 'URL must be an absolute http(s) URL or start with /',
  })

export const helpCenterHeaderLinkSchema = z.object({
  label: z.string().trim().min(1, 'Label is required').max(60),
  url: helpCenterHeaderLinkUrl,
})

export const updateHelpCenterConfigSchema = z.object({
  homepageTitle: z.string().min(1).max(200).optional(),
  homepageDescription: z.string().max(500).optional(),
  /** Wholesale replacement — the header renders at most 3 links. */
  headerLinks: z.array(helpCenterHeaderLinkSchema).max(3).optional(),
})

export const updateHelpCenterSeoSchema = z.object({
  metaDescription: z.string().max(500).optional(),
  structuredDataEnabled: z.boolean().optional(),
  indexable: z.boolean().optional(),
})

/** The registry exposes only the editable fields, including on nested patches. */
export const helpCenterPatchSchema = updateHelpCenterConfigSchema
  .extend({
    headerLinks: z.array(helpCenterHeaderLinkSchema.strict()).max(3).optional(),
    seo: updateHelpCenterSeoSchema.strict().optional(),
  })
  .strict()
export const helpCenterValueSchema = helpCenterPatchSchema.required().extend({
  seo: updateHelpCenterSeoSchema.required(),
})

export const helpCenterLocaleChromeSchema = z.object({
  homepageTitle: z.string().max(200),
  homepageDescription: z.string().max(500),
  searchPlaceholder: z.string().max(200),
})

export const updateHelpCenterLocaleChromeSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES),
  chrome: helpCenterLocaleChromeSchema.partial(),
})
