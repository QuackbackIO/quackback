import { createContext } from 'react'

/**
 * Whether the page must carry no Quackback logo: the workspace bought branding
 * removal, or the workspace could not be read, so nothing says it did not. The
 * root document provides it, as the error pages can render with no router
 * context to read.
 */
export const BrandingRemovedContext = createContext(false)
