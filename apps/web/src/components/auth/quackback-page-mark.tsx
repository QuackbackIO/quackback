import { useRouteContext } from '@tanstack/react-router'
import { PortalBrandMark } from './portal-brand-mark'

/** The workspace's logo and name above a standalone page its customers see. */
export function WorkspacePageMark() {
  return (
    <div className="mb-8 flex items-center justify-center">
      <PortalBrandMark variant="row" />
    </div>
  )
}

/**
 * Quackback's logo and name above a standalone page for the workspace's team,
 * unless the workspace bought branding removal.
 */
export function QuackbackPageMark() {
  const removed = useRouteContext({
    from: '__root__',
    select: (context) => !!context.brandingRemoved,
  })
  if (removed) return null
  return (
    <div className="mb-8 flex items-center justify-center gap-2">
      <img src="/logo.png" alt="" className="h-6 w-6 rounded" />
      <span className="text-sm font-medium text-muted-foreground">Quackback</span>
    </div>
  )
}
