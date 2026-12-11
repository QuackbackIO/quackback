import { createContext } from 'react'

/** The workspace's own brand, as the error pages show it. */
export interface WorkspaceBrand {
  name: string
  logoUrl?: string | null
  headerLogoUrl?: string | null
}

/**
 * Whether the page must carry no Quackback logo, and whose to show instead: the
 * workspace's brand once it bought branding removal; `true` when the workspace
 * could not be read, so nothing says it did not. The root document provides it,
 * as the error pages can render with no router context to read.
 */
export const BrandingRemovedContext = createContext<WorkspaceBrand | boolean>(false)
