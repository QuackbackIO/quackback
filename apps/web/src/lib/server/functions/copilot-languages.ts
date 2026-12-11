import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'

/** The supported languages, the default first, for Copilot's "Translate to". */
export const getCopilotLanguagesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.COPILOT_USE })
  const { getSupportedLanguages } =
    await import('@/lib/server/domains/settings/supported-languages')
  const { defaultLanguage, extra } = await getSupportedLanguages()
  return [defaultLanguage, ...extra]
})
