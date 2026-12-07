/**
 * Admin pages that take the whole frame: they render inside the admin frame
 * (one <main>, the admin tokens) but without the app sidebar.
 */
const FULL_PAGE_PATHS = ['/admin/settings/portal/customise']

export function isFullPageAdminPath(pathname: string): boolean {
  return FULL_PAGE_PATHS.includes(trimTrailingSlash(pathname))
}

/**
 * Admin pages where the Cloud help launcher stays hidden: it sits fixed in the
 * bottom-right corner, over the inbox reply composer's send button. Help,
 * Contact us still opens the panel. (/admin/tickets redirects to the inbox.)
 */
const LAUNCHER_HIDDEN_PATHS = ['/admin/inbox']

export function isLauncherHiddenAdminPath(pathname: string): boolean {
  const path = trimTrailingSlash(pathname)
  return LAUNCHER_HIDDEN_PATHS.some((p) => path === p || path.startsWith(`${p}/`))
}

function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname
}
