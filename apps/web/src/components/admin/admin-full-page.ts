/**
 * Admin pages that take the whole frame: they render inside the admin frame
 * (one <main>, the admin tokens) but without the app sidebar.
 */
const FULL_PAGE_PATHS = ['/admin/settings/portal/customise']

export function isFullPageAdminPath(pathname: string): boolean {
  return FULL_PAGE_PATHS.includes(trimTrailingSlash(pathname))
}

/**
 * The Cloud help launcher shows on Home only. It sits fixed in the bottom-right
 * corner, where other admin pages keep their own controls (the inbox reply
 * composer's send button among them). Help, Contact us opens the panel from
 * any page.
 */
export function isLauncherShownAdminPath(pathname: string): boolean {
  return trimTrailingSlash(pathname) === '/admin'
}

function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname
}
