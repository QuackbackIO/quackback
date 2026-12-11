import { useBrandingRemoved } from '@/lib/client/hooks/use-root-context'
import { PortalBrandMark } from './portal-brand-mark'

/**
 * Quackback's logo and name above a standalone page, such as an invitation; the
 * workspace's own once it bought branding removal. `workspaceShown`: the page
 * already shows the workspace, so there is nothing to put in Quackback's place.
 */
export function QuackbackPageMark({ workspaceShown = false }: { workspaceShown?: boolean }) {
  const brandingRemoved = useBrandingRemoved()
  if (brandingRemoved && workspaceShown) return null
  return (
    <div className="mb-8 flex items-center justify-center gap-2">
      {brandingRemoved ? (
        <PortalBrandMark variant="row" />
      ) : (
        <>
          <img src="/logo.png" alt="" className="h-6 w-6 rounded" />
          <span className="text-sm font-medium text-muted-foreground">Quackback</span>
        </>
      )}
    </div>
  )
}
