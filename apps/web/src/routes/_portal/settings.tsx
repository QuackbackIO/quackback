import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { SettingsNav } from '@/components/settings/settings-nav'
import { AreaMessages } from '@/components/shared/area-messages'
import { DEFAULT_LOCALE, seedAreaMessages } from '@/lib/shared/i18n'
import { buildSigninRedirect } from '@/lib/shared/auth-prompt'
import { isTeamMember } from '@/lib/shared/roles'

/**
 * Settings layout for authenticated users.
 * Provides sidebar navigation for profile and preferences.
 * Requires authentication - redirects to login if not authenticated.
 */
export const Route = createFileRoute('/_portal/settings')({
  beforeLoad: ({ context, location }) => {
    // Require authentication for settings pages
    if (!context.session?.user) {
      // Only carry this fixed same-origin destination through sign-in.
      // The approval code is entered in the dialog and never appears in a URL.
      if (
        location.pathname === '/settings/api-keys' &&
        new URLSearchParams(location.searchStr).get('cli') === '1'
      ) {
        throw redirect(buildSigninRedirect('/settings/api-keys?cli=1'))
      }
      throw redirect({ to: '/' })
    }
  },
  // Settings strings stay out of the catalog every other page seeds; these
  // pages read them with the page.
  loader: async ({ context }) => ({
    messages: await seedAreaMessages(context.visitorLocale ?? DEFAULT_LOCALE, 'settings'),
  }),
  component: SettingsLayout,
})

function SettingsLayout() {
  const { messages } = Route.useLoaderData()
  const { userRole } = Route.useRouteContext()
  return (
    <AreaMessages area="settings" messages={messages}>
      <div className="mx-auto max-w-6xl w-full flex flex-col md:flex-row gap-4 md:gap-8 px-4 sm:px-6 py-6 md:py-8 flex-1 animate-in fade-in duration-200">
        <SettingsNav showApiKeys={isTeamMember(userRole)} />
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </AreaMessages>
  )
}
