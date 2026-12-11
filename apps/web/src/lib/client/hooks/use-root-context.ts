import { useRouteContext } from '@tanstack/react-router'
import { useMemo } from 'react'
import { useIntl } from 'react-intl'
import { sameLanguage } from '@/lib/shared/content-language'
import type { PermissionKey } from '@/lib/shared/permissions'
import { isProductEnabled, type FeatureFlags, type ProductId } from '@/lib/shared/types/settings'
import { expandSectionLinks } from '@/lib/shared/section-links'

/**
 * Named reads of the route context. Every navigation hands the tree a new
 * context object, while the parts inside it stay the same objects until the
 * viewer, their role or the workspace changes (route-context-memo.ts). Each
 * hook selects one part, or the answer derived from it, so its caller renders
 * again only when that changed, never because the context object around it did.
 */

export function useWorkspaceSettings() {
  return useRouteContext({ from: '__root__', select: (context) => context.settings })
}

export function useSessionContext() {
  return useRouteContext({ from: '__root__', select: (context) => context.session })
}

/** The language this viewer reads the portal in (chosen, then browser, then main). */
export function useVisitorLocale() {
  return useRouteContext({ from: '__root__', select: (context) => context.visitorLocale })
}

export function useUserRole() {
  return useRouteContext({ from: '__root__', select: (context) => context.userRole })
}

export function useBaseUrl() {
  return useRouteContext({ from: '__root__', select: (context) => context.baseUrl })
}

/**
 * Where each portal section is linked (its own host, or the primary origin),
 * and the origin this page is served at. Null before the bootstrap has a base
 * URL. The bootstrap sends only the exception; this rebuilds the full table.
 */
export function useSectionLinks() {
  const baseUrl = useBaseUrl()
  const links = useRouteContext({ from: '__root__', select: (context) => context.sectionLinks })
  return useMemo(() => expandSectionLinks(baseUrl, links), [baseUrl, links])
}

/** Whether this deployment sells plans: false on every self-hosted install. */
export function useBillingEnabled(): boolean {
  return useRouteContext({ from: '__root__', select: (context) => !!context.billingEnabled })
}

/** Self-hosted, not the Cloud fleet, not switched off: the GitHub star prompt may show. */
export function useGithubStarPrompt(): boolean {
  return useRouteContext({ from: '__root__', select: (context) => !!context.githubStarPrompt })
}

/**
 * Whether feedback posts are translated for this reader: the language of
 * the page they read is one posts are translated into
 * (`BootstrapData.postTranslationLanguages`). The widget's page language is
 * its host's, so this reads the page's, not the visitor's.
 */
export function usePostTranslationOn(): boolean {
  const { locale } = useIntl()
  return useRouteContext({
    from: '__root__',
    select: (context) =>
      !!context.postTranslationLanguages?.some((language) => sameLanguage(language, locale)),
  })
}

/** The workspace's name; undefined when the workspace could not be read. */
export function useWorkspaceName(): string | undefined {
  return useRouteContext({ from: '__root__', select: (context) => context.settings?.name })
}

/** The workspace bought branding removal, so pages carry no Quackback name or logo. */
export function useBrandingRemoved(): boolean {
  return useRouteContext({ from: '__root__', select: (context) => !!context.brandingRemoved })
}

export function useCloudEnabled(): boolean {
  return useRouteContext({ from: '__root__', select: (context) => !!context.cloudEnabled })
}

/**
 * Whether section domains work the Cloud way (`BootstrapData.sectionDomainsCloud`):
 * the Custom domains tab and dialog read this, not `useCloudEnabled`, so a
 * pooled workspace whose projection has not landed never offers the
 * self-hosted record and check.
 */
export function useSectionDomainsCloud(): boolean {
  return useRouteContext({ from: '__root__', select: (context) => !!context.sectionDomainsCloud })
}

export function useProductAnalyticsConfig() {
  return useRouteContext({
    from: '__root__',
    select: (context) => context.productAnalytics ?? null,
  })
}

export function useManagedFieldPaths() {
  return useRouteContext({ from: '__root__', select: (context) => context.managedFieldPaths })
}

export function useFeatureFlags() {
  return useRouteContext({
    from: '__root__',
    select: (context) => context.settings?.featureFlags,
  })
}

export function useFeatureFlag(flag: keyof FeatureFlags): boolean {
  return useRouteContext({
    from: '__root__',
    select: (context) => context.settings?.featureFlags?.[flag] ?? false,
  })
}

export function useProductEnabled(product: ProductId): boolean {
  return useRouteContext({
    from: '__root__',
    select: (context) => isProductEnabled(context.settings?.featureFlags, product),
  })
}

/** The signed-in team member's principal id, inside the admin shell. */
export function usePrincipalId(): string | undefined {
  return useRouteContext({
    from: '/admin',
    select: (context) => (context as { principal?: { id?: string } | null }).principal?.id,
  })
}

/**
 * The viewer's resolved permissions, from the set the admin shell's beforeLoad
 * already computed. Render-only: every mutation is still enforced server-side
 * via requireAuth({ permission }), so a stale value here can only hide or show
 * affordances, never grant access.
 *
 * They live here, in a module the entry chunk already carries, rather than in
 * a file of their own: the portal post view and many admin pages use them from
 * separate lazy chunks, so a module of their own becomes a shared chunk and an
 * extra request on each of those pages.
 */
function permissionsOf(context: unknown): PermissionKey[] | undefined {
  return (context as { permissions?: PermissionKey[] }).permissions
}

export function usePermissions(): ReadonlySet<PermissionKey> {
  const permissions = useRouteContext({ from: '/admin', select: permissionsOf })
  return useMemo(() => new Set(permissions ?? []), [permissions])
}

export function useHasPermission(permission: PermissionKey): boolean {
  return useRouteContext({
    from: '/admin',
    select: (context) => permissionsOf(context)?.includes(permission) ?? false,
  })
}
