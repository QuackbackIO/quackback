/**
 * security.txt (RFC 9116)
 *
 * GET /.well-known/security.txt
 *
 * Where to report a security problem, in the format scanners and researchers
 * look for.
 */

import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/.well-known/security.txt')({
  server: {
    handlers: {
      GET: async () => {
        const { buildSecurityTxt } = await import('@/lib/server/security-txt')
        return new Response(buildSecurityTxt(new Date()), {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=86400',
            Vary: 'Host',
          },
        })
      },
    },
  },
})
