import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { MAX_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'

// Keep the original v1 digest when delivery is enabled. A silent release
// has a different digest so an ambiguous retry cannot change its audience.
export const releaseSchema = z.strictObject({
  workspaceId: z.string().refine((id) => isValidTypeId(id, 'workspace')),
  notify: z.boolean().optional().meta({
    description:
      'Defaults to true. Set false to skip subscriber email, in-app notifications and the changelog.published event, including its webhooks.',
  }),
  key: z
    .string()
    .max(200)
    .regex(/^[a-zA-Z0-9][\w./-]*@[a-zA-Z0-9][\w.+/-]*$/),
  title: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !!value.trim() && !/[\0\r\n]/.test(value)),
  content: z
    .string()
    .min(1)
    .max(MAX_MARKDOWN_LENGTH)
    .refine((value) => !!value.trim() && !value.includes('\0')),
})
export type ReleaseInput = z.infer<typeof releaseSchema>
