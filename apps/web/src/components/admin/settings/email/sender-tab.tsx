/**
 * Settings > Email, Sender tab: the addresses email comes from and which one
 * each kind of email uses. Loaded only when the tab is open. An old link to
 * the Send from card (`#send-from`) lands here; the card is drawn after the
 * router's own scroll to the hash, so it is scrolled to once it is there.
 */
import { useEffect } from 'react'
import { WorkspaceEmailSettings } from '@/components/admin/channels/email-channel-settings'
import { SENDER_SURFACES, type SenderSurfaceKey } from '@/components/admin/channels/send-from-card'
import { EmailTransportCard } from '@/components/admin/channels/email-transport-card'
import { EmailFooterCard } from './email-footer-card'
import { useFeatureFlags } from '@/lib/client/hooks/use-root-context'
import { emailModuleOn } from '@/lib/shared/email-settings-tabs'
import type { FeatureFlags } from '@/lib/shared/types/settings'

/** The kinds of email with a row of their own: one per product that is on. */
export function senderSurfacesFor(
  flags: Partial<FeatureFlags> | null | undefined
): SenderSurfaceKey[] {
  return SENDER_SURFACES.filter((surface) => emailModuleOn(flags, surface))
}

/** Scroll to the element the hash names once it is drawn (it may wait on a read). */
function useScrollToHash() {
  useEffect(() => {
    const id = window.location.hash.replace(/^#/, '')
    if (!id) return
    let frames = 0
    let handle = 0
    const tryScroll = () => {
      const el = document.getElementById(id)
      if (el) {
        el.scrollIntoView({ block: 'start' })
        return
      }
      // Give the page's reads a few seconds to draw the card.
      if (++frames < 300) handle = window.requestAnimationFrame(tryScroll)
    }
    tryScroll()
    return () => window.cancelAnimationFrame(handle)
  }, [])
}

export function SenderTab() {
  const flags = useFeatureFlags()
  useScrollToHash()
  return (
    <div className="space-y-6">
      <WorkspaceEmailSettings surfaces={senderSurfacesFor(flags)} />
      <EmailFooterCard />
      <EmailTransportCard />
    </div>
  )
}
