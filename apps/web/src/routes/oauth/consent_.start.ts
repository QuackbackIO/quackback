import { createFileRoute } from '@tanstack/react-router'
import { consentPageLocation, consentRestartLocation } from '@/lib/shared/oauth-consent-query'

/**
 * Better Auth's consent page (`consentPage`): hands the signed authorize query
 * to `/oauth/consent` in one param, unchanged, so the page can post it back
 * and the signature still matches. A query signed with less than the whole
 * scope catalogue goes back through the authorize route first, so the page can
 * always grant what the person picks. See lib/shared/oauth-consent-query.ts.
 */
export const Route = createFileRoute('/oauth/consent_/start')({
  server: {
    handlers: {
      GET: ({ request }) => {
        const search = new URL(request.url).search
        return new Response(null, {
          status: 302,
          headers: {
            Location: consentRestartLocation(search) ?? consentPageLocation(search),
            'Cache-Control': 'no-store',
          },
        })
      },
    },
  },
})
