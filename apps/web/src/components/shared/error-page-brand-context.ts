import { createContext } from 'react'

/** The workspace's own brand, as the error pages show it. */
export interface WorkspaceBrand {
  name: string
  logoUrl?: string | null
  headerLogoUrl?: string | null
}

/**
 * Whose logo an error page shows: the workspace's on the pages its customers
 * see, and everywhere once it bought branding removal; Quackback's when `false`;
 * none when `true`, as when the workspace could not be read and may have bought
 * it. The root document provides it, as the error pages can render with no
 * router context to read.
 */
export const ErrorPageBrandContext = createContext<WorkspaceBrand | boolean>(false)
