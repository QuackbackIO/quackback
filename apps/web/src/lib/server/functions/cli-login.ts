import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { personalKeyRequest } from '@/lib/shared/personal-key-request'
import { isTeamMember } from '@/lib/shared/roles'
import { requireAuth } from './auth-helpers'

export const approveCliLoginFn = createServerFn({ method: 'POST' })
  .validator(z.object({ userCode: z.string().max(16), options: personalKeyRequest }))
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    if (!isTeamMember(auth.principal.role)) return { ok: false, code: 'INVALID_CODE' } as const
    const { approveCliLogin } = await import('@/lib/server/domains/api-keys/cli-login')
    return approveCliLogin(getRequest(), auth, data.userCode, data.options)
  })
