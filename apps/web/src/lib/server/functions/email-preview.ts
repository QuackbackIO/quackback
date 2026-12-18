/**
 * Email previews and test sends (Settings > Email, an email's sheet). Anyone
 * who can open the Emails tab may preview any email and send a test of it to
 * themselves; the test goes only to their own address, never a typed one.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'

const previewSchema = z.object({
  purposeId: z.string().min(1).max(100),
  templateIndex: z.number().int().min(0).max(10).optional(),
  locale: z.string().min(2).max(10).optional(),
})

/** The signed-in teammate, as the preview and the test address. */
function viewerOf(auth: Awaited<ReturnType<typeof requireAuth>>) {
  return {
    userId: auth.user.id,
    principalId: auth.principal.id,
    name: auth.user.name,
    email: auth.user.email,
    permissions: auth.permissions,
  }
}

/** One email on sample content: its subject, HTML, plain text and From. */
export const renderEmailPreviewFn = createServerFn({ method: 'POST' })
  .validator(previewSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    assertAnyPermission(auth, EMAIL_SWITCH_READ_PERMISSIONS)
    const { renderEmailPreview } = await import('@/lib/server/email/email-preview')
    return renderEmailPreview(viewerOf(auth), data)
  })

/** Send that email to the signed-in person. Refusals come back as values. */
export const sendEmailTestFn = createServerFn({ method: 'POST' })
  .validator(previewSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    assertAnyPermission(auth, EMAIL_SWITCH_READ_PERMISSIONS)
    const { sendEmailTestToSelf } = await import('@/lib/server/email/email-preview')
    return sendEmailTestToSelf(viewerOf(auth), data)
  })
