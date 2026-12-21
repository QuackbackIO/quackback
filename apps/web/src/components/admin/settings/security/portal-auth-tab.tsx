import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { useState, useRef } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { ArrowPathIcon, ArrowRightIcon, PlusIcon, XMarkIcon } from '@heroicons/react/24/solid'
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { VisibilityTiles } from '@/components/admin/settings/visibility-tiles'
import { AUTOSAVE } from '@/lib/client/autosave'
import { PortalPrivacyDialog } from '@/components/admin/settings/portal-privacy-dialog'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { updatePortalAccessFn } from '@/lib/server/functions/portal-access'
import { updatePortalConfigFn } from '@/lib/server/functions/settings'
import { listSegmentsFn } from '@/lib/server/functions/admin'
import { settingsQueries } from '@/lib/client/queries/settings'
import { InvitePeopleDialog, InviteSentNotice } from '@/components/admin/users/invite-people-dialog'
import { AreaMessages } from '@/components/shared/area-messages'
import { usePortalInvites } from '@/components/admin/users/use-portal-invites'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { cn } from '@/lib/shared/utils'
import type { PortalConfig } from '@/lib/shared/types/settings'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'

interface PortalAuthTabProps {
  /**
   * `authConfig.openSignup` — the workspace-wide answer the portal falls back
   * to when it has never been given one of its own. Passed in so the signup
   * toggle can show what the portal is ACTUALLY doing rather than a guess; see
   * `signupOpenFor` in `auth/signup-policy.ts` for the fallback itself.
   */
  teamOpenSignup: boolean
}

/**
 * Portal access tab — first of three concern-scoped tabs on the
 * /authentication page. Sole purpose is to control WHO can view the
 * portal: visibility (public/private), and the four authorization
 * channels that grant access to additional visitors when private
 * (allowed email domains, email invites, allowed segments, widget
 * sign-in).
 *
 * HOW visitors authenticate (password / magic link / social / OIDC)
 * lives on the sibling 'Sign-in providers' tab. WHO on the team has
 * what access (2FA enforcement, SSO summary) lives on the 'Team
 * access' tab.
 */
// ---------------------------------------------------------------------------
// Visibility options
// ---------------------------------------------------------------------------

type Visibility = 'public' | 'private'

const VISIBILITY_OPTIONS = [
  {
    value: 'public',
    title: { id: 'admin.settings.workspace.portalAuthTab.everyone', defaultMessage: 'Everyone' },
    description: {
      id: 'admin.settings.workspace.portalAuthTab.everyoneDescription',
      defaultMessage: 'Anyone can view your portal without signing in.',
    },
  },
  {
    value: 'private',
    title: {
      id: 'admin.settings.workspace.portalAuthTab.invitedOnly',
      defaultMessage: 'Only your team and users you invite',
    },
    description: {
      id: 'admin.settings.workspace.portalAuthTab.invitedOnlyDescription',
      defaultMessage: 'Everyone else sees a sign-in page.',
    },
  },
] satisfies { value: Visibility; title: MessageDescriptor; description: MessageDescriptor }[]

const PORTAL_CONFIG_KEY = settingsQueries.portalConfig().queryKey

/** Each save on this tab writes the portal config; the prefix finds them all. */
const PORTAL_SAVE_KEY = ['settings', 'portalConfig', 'save'] as const
const ANON_SAVE_KEY = [...PORTAL_SAVE_KEY, 'allowAnonymous'] as const
const SIGNUP_SAVE_KEY = [...PORTAL_SAVE_KEY, 'openSignup'] as const
const ACCESS_SAVE_KEY = [...PORTAL_SAVE_KEY, 'access'] as const

/**
 * Shows a save in the cached portal config as it starts, so a copy of the tab
 * mounted mid-save (after a tab switch or a trip to another page) shows it
 * too. Returns the config as it was, to put back if the save fails.
 */
async function writeAhead(
  queryClient: QueryClient,
  change: (config: PortalConfig) => PortalConfig
): Promise<PortalConfig | undefined> {
  await queryClient.cancelQueries({ queryKey: PORTAL_CONFIG_KEY, exact: true })
  const previous = queryClient.getQueryData<PortalConfig>(PORTAL_CONFIG_KEY)
  if (previous) queryClient.setQueryData(PORTAL_CONFIG_KEY, change(previous))
  return previous
}

/**
 * Refetches the portal config once the last save on this tab settles. A
 * refetch while another save is on its way would show that save's control as
 * it was before it. Returned from onSettled, so the save stays pending (and the
 * controls disabled) until the cache holds what the server stored.
 */
function refreshWhenLastSettles(queryClient: QueryClient) {
  if (queryClient.isMutating({ mutationKey: PORTAL_SAVE_KEY }) > 1) return
  return queryClient.invalidateQueries({ queryKey: PORTAL_CONFIG_KEY })
}

export function PortalAuthTab({ teamOpenSignup }: PortalAuthTabProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const portalConfig = useSuspenseQuery(settingsQueries.portalConfig()).data

  // --- Portal visibility + allowed-domains: shared busy lock ---
  //
  // A single `accessBusy` flag covers both visibility and domain saves so
  // the two fields can never race. Refs hold the current logical values so
  // that every call to `applyAccess` reads fresh state regardless of when
  // the closure was created — no stale capture is possible.

  const visibility = (portalConfig.access?.visibility ?? 'public') as Visibility
  const visibilityRef = useRef(visibility)
  visibilityRef.current = visibility

  const allowedDomains = portalConfig.access?.allowedDomains ?? []
  const allowedDomainsRef = useRef(allowedDomains)
  allowedDomainsRef.current = allowedDomains

  const widgetSignIn = portalConfig.access?.widgetSignIn ?? false
  const widgetSignInRef = useRef(widgetSignIn)
  widgetSignInRef.current = widgetSignIn

  const allowedSegmentIds = portalConfig.access?.allowedSegmentIds ?? []
  const allowedSegmentIdsRef = useRef(allowedSegmentIds)
  allowedSegmentIdsRef.current = allowedSegmentIds

  const segmentsQuery = useQuery({
    queryKey: ['admin', 'segments'] as const,
    queryFn: () => listSegmentsFn(),
    staleTime: 60_000,
  })

  const [dialogOpen, setDialogOpen] = useState(false)
  const [pendingVisibility, setPendingVisibility] = useState<Visibility | null>(null)
  const [domainInput, setDomainInput] = useState('')
  const [domainInputError, setDomainInputError] = useState<string | null>(null)

  // --- Self-service signup ---
  //
  // Its own busy flag rather than the access lock: it writes a different
  // column through a different endpoint, so serialising it against visibility
  // saves would only make two independent controls block each other.
  //
  // An absent `portalConfig.openSignup` means this portal has never been given
  // an answer of its own and follows the workspace-wide one, which is what the
  // policy does. Showing that resolved value is the point: an admin has to see
  // what the portal is doing before deciding to change it. The first save
  // writes an explicit portal answer, and the fallback stops applying.
  const openSignup = portalConfig.openSignup ?? teamOpenSignup

  // Workspace-wide master switch for anonymous interaction. Collapsed in
  // migration 0084 from the legacy anonymousVoting / Commenting / Posting
  // trio — per-board access tiers carry the finer-grained restrictions.
  const allowAnonymous = portalConfig.features?.allowAnonymous ?? true

  // Each save is an autosave mutation: the header shows its status and a
  // failure puts back the fields it changed and shows the one toast. The
  // callbacks live on the mutation, not the component, so they still run when
  // the tab has unmounted before the save answers.
  const onSaved = () => void router.invalidate()

  const anonMutation = useMutation({
    mutationKey: ANON_SAVE_KEY,
    meta: AUTOSAVE,
    mutationFn: (next: boolean) =>
      updatePortalConfigFn({ data: { features: { allowAnonymous: next } } }),
    onMutate: async (next) => {
      const previous = await writeAhead(queryClient, (config) => ({
        ...config,
        features: { ...config.features, allowAnonymous: next },
      }))
      return { previous: previous?.features?.allowAnonymous }
    },
    onSuccess: onSaved,
    onError: (_error, _next, context) => {
      const previous = context?.previous
      if (previous === undefined) return
      queryClient.setQueryData<PortalConfig>(
        PORTAL_CONFIG_KEY,
        (config) =>
          config && { ...config, features: { ...config.features, allowAnonymous: previous } }
      )
    },
    onSettled: () => refreshWhenLastSettles(queryClient),
  })
  const anonBusy = useIsMutating({ mutationKey: ANON_SAVE_KEY }) > 0

  const signupMutation = useMutation({
    mutationKey: SIGNUP_SAVE_KEY,
    meta: AUTOSAVE,
    mutationFn: (next: boolean) => updatePortalConfigFn({ data: { openSignup: next } }),
    onMutate: async (next) => {
      const previous = await writeAhead(queryClient, (config) => ({ ...config, openSignup: next }))
      return { previous: previous?.openSignup }
    },
    onSuccess: onSaved,
    onError: (_error, _next, context) => {
      if (!context) return
      queryClient.setQueryData<PortalConfig>(
        PORTAL_CONFIG_KEY,
        (config) => config && { ...config, openSignup: context.previous }
      )
    },
    onSettled: () => refreshWhenLastSettles(queryClient),
  })
  const signupBusy = useIsMutating({ mutationKey: SIGNUP_SAVE_KEY }) > 0

  /**
   * Single save path for visibility, domain, and widget sign-in changes.
   *
   * The changed field is supplied explicitly by the caller; all peer fields
   * are read from their refs so stale-closure captures are impossible. This
   * ensures:
   *  - No two saves overlap (`isAccessBusy` gates all the controls).
   *  - No field persists a stale value: the caller owns its field, refs own
   *    the peers.
   */
  const accessMutation = useMutation({
    mutationKey: ACCESS_SAVE_KEY,
    meta: AUTOSAVE,
    mutationFn: (next: {
      visibility: Visibility
      allowedDomains: string[]
      widgetSignIn: boolean
      allowedSegmentIds: string[]
    }) => updatePortalAccessFn({ data: next }),
    onMutate: async (next) => {
      const previous = await writeAhead(queryClient, (config) => ({
        ...config,
        access: { ...config.access, ...next },
      }))
      return { previous: previous?.access }
    },
    onSuccess: onSaved,
    onError: (_error, _next, context) => {
      if (!context) return
      queryClient.setQueryData<PortalConfig>(
        PORTAL_CONFIG_KEY,
        (config) => config && { ...config, access: context.previous }
      )
    },
    onSettled: () => refreshWhenLastSettles(queryClient),
  })
  const isAccessBusy = useIsMutating({ mutationKey: ACCESS_SAVE_KEY }) > 0

  function applyAccess(
    nextVisibility: Visibility,
    nextDomains: string[],
    nextWidgetSignIn?: boolean,
    nextSegmentIds?: string[]
  ) {
    accessMutation.mutate({
      visibility: nextVisibility,
      allowedDomains: nextDomains,
      widgetSignIn: nextWidgetSignIn ?? widgetSignInRef.current,
      allowedSegmentIds: nextSegmentIds ?? allowedSegmentIdsRef.current,
    })
  }

  function handleVisibilitySelect(next: Visibility) {
    if (next === visibilityRef.current || isAccessBusy) return

    if (next === 'private') {
      setPendingVisibility('private')
      setDialogOpen(true)
    } else {
      // Changing to public: keep current domains (ref) alongside new visibility
      applyAccess('public', allowedDomainsRef.current)
    }
  }

  function handleConfirmPrivate() {
    setDialogOpen(false)
    if (pendingVisibility === 'private') {
      setPendingVisibility(null)
      // Changing to private: keep current domains (ref) alongside new visibility
      applyAccess('private', allowedDomainsRef.current)
    }
  }

  function handleCancelDialog(open: boolean) {
    if (!open) {
      setPendingVisibility(null)
    }
    setDialogOpen(open)
  }

  function handleAddDomain() {
    const raw = domainInput.trim().toLowerCase().replace(/^@/, '')
    if (!raw) return

    // Basic client-side validation matching server normalization rules
    if (raw.includes('://') || raw.includes('@') || /\s/.test(raw) || !raw.includes('.')) {
      setDomainInputError(
        intl.formatMessage({
          id: 'admin.settings.workspace.portalAuthTab.invalidDomain',
          defaultMessage: 'Enter a valid domain, e.g. acme.com',
        })
      )
      return
    }

    if (allowedDomainsRef.current.includes(raw)) {
      setDomainInputError(
        intl.formatMessage({
          id: 'admin.settings.workspace.portalAuthTab.domainInList',
          defaultMessage: 'Domain already in the list',
        })
      )
      return
    }

    setDomainInputError(null)
    setDomainInput('')
    // Keep current visibility (ref); update domains
    applyAccess(visibilityRef.current, [...allowedDomainsRef.current, raw])
  }

  function handleRemoveDomain(domain: string) {
    // Keep current visibility (ref); update domains
    applyAccess(
      visibilityRef.current,
      allowedDomainsRef.current.filter((d) => d !== domain)
    )
  }

  function handleDomainKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleAddDomain()
    }
  }

  // Managed-paths handling moved with the sign-in cards to the
  // Sign-in providers tab. The portal-access surface doesn't
  // currently expose any settings governed by config-file
  // management, so no `isManaged` plumbing is needed here.

  return (
    <div className="space-y-6">
      {/* Portal visibility: the who-can-view choice and the anonymous switch.
          The four authorization channels each get their own SettingsCard below
          (only when private) so each one stands on its own. */}
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.portalAuthTab.portalVisibility',
          defaultMessage: 'Portal visibility',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.portalAuthTab.chooseWhoCanView',
          defaultMessage: 'Choose who can view your portal.',
        })}
      >
        <div className="space-y-4">
          <VisibilityTiles
            name="portal-visibility"
            value={visibility}
            onChange={handleVisibilitySelect}
            options={VISIBILITY_OPTIONS.map((option) => ({
              ...option,
              title: intl.formatMessage(option.title),
              description: intl.formatMessage(option.description),
            }))}
            disabled={isAccessBusy}
            className="sm:grid-cols-2"
          />

          {/* Directly under the tiles, so the team-always-has-access reassurance
              appears at the exact moment an admin picks the private option. */}
          {visibility === 'private' && (
            <p className="text-[13px] text-muted-foreground">
              <span className="font-medium text-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.portalAuthTab.yourTeamAlwaysHas"
                  defaultMessage="Your team always has access."
                />
              </span>{' '}
              <FormattedMessage
                id="admin.settings.workspace.portalAuthTab.useTheCardsBelow"
                defaultMessage="Use the cards below to authorize additional visitors."
              />
            </p>
          )}

          <div className="border-t border-border/50 pt-1">
            <SettingRow
              label={intl.formatMessage({
                id: 'admin.settings.workspace.portalAuthTab.allowAnonymousInteraction',
                defaultMessage: 'Allow anonymous interaction',
              })}
              description={intl.formatMessage({
                id: 'admin.settings.workspace.portalAuthTab.whenOffAllBoards',
                defaultMessage:
                  'When off, all boards require sign-in for voting, commenting, and submitting posts.',
              })}
              htmlFor="allow-anonymous"
              className="pb-0"
              control={
                <Switch
                  id="allow-anonymous"
                  checked={allowAnonymous}
                  onCheckedChange={(checked) => anonMutation.mutate(checked)}
                  disabled={anonBusy}
                  aria-label={intl.formatMessage({
                    id: 'admin.settings.workspace.portalAuthTab.allowAnonymousInteraction2',
                    defaultMessage: 'Allow anonymous interaction',
                  })}
                />
              }
            />
          </div>
        </div>
      </SettingsCard>

      {/* Who may open an account, as opposed to who may look. Kept a peer of
          visibility and shown in both modes: a public portal that anyone can
          read still has to decide whether anyone can join it. */}
      <SettingsCard>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.workspace.portalAuthTab.letVisitorsCreateAn',
            defaultMessage: 'Let visitors create an account',
          })}
          description={
            openSignup
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.portalAuthTab.openSignupOn',
                  defaultMessage: 'Anyone can create an account to post, vote and comment.',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.portalAuthTab.openSignupOff',
                  defaultMessage:
                    'Only users you invite, and users already holding an account, can sign in.',
                })
          }
          htmlFor="portal-open-signup-toggle"
          className="py-0"
          control={
            <Switch
              id="portal-open-signup-toggle"
              checked={openSignup}
              onCheckedChange={(checked) => signupMutation.mutate(checked)}
              disabled={signupBusy}
              aria-label={intl.formatMessage({
                id: 'admin.settings.workspace.portalAuthTab.letVisitorsCreateAn2',
                defaultMessage: 'Let visitors create an account',
              })}
            />
          }
        />
      </SettingsCard>

      {/* The authorization channels — each a peer card of Portal visibility,
          only shown when Private is selected. Public mode collapses all four
          since they only ever affect non-team visitors on a private portal. */}
      {visibility === 'private' && (
        <>
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.workspace.portalAuthTab.allowedEmailDomains',
              defaultMessage: 'Allowed email domains',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.workspace.portalAuthTab.anyoneSignedInWith',
              defaultMessage:
                'Anyone signed in with a verified email on these domains can view the portal.',
            })}
          >
            <div className="space-y-4">
              <div className="flex gap-2">
                <div className="flex-1">
                  <Input
                    value={domainInput}
                    onChange={(e) => {
                      setDomainInput(e.target.value)
                      if (domainInputError) setDomainInputError(null)
                    }}
                    onKeyDown={handleDomainKeyDown}
                    placeholder="acme.com"
                    disabled={isAccessBusy}
                    aria-label={intl.formatMessage({
                      id: 'admin.settings.workspace.portalAuthTab.addEmailDomain',
                      defaultMessage: 'Add email domain',
                    })}
                    aria-invalid={!!domainInputError}
                    className={cn(domainInputError && 'border-destructive')}
                  />
                  {domainInputError && (
                    <p className="mt-1 text-xs text-destructive">{domainInputError}</p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddDomain}
                  disabled={!domainInput.trim() || isAccessBusy}
                  className="h-9 shrink-0"
                >
                  <PlusIcon className="me-1 h-3.5 w-3.5" />
                  <FormattedMessage
                    id="admin.settings.workspace.portalAuthTab.add"
                    defaultMessage="Add"
                  />
                </Button>
              </div>

              {allowedDomains.length > 0 ? (
                <ul
                  className="space-y-1.5"
                  role="list"
                  aria-label={intl.formatMessage({
                    id: 'admin.settings.workspace.portalAuthTab.allowedDomains',
                    defaultMessage: 'Allowed domains',
                  })}
                >
                  {allowedDomains.map((domain) => (
                    <li
                      key={domain}
                      className="flex items-center justify-between rounded-md border border-border/50 bg-muted/30 px-3 py-1.5"
                    >
                      <span className="text-sm font-mono">{domain}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDomain(domain)}
                        disabled={isAccessBusy}
                        className="ms-2 rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40 transition-colors"
                        aria-label={intl.formatMessage(
                          {
                            id: 'admin.settings.workspace.portalAuthTab.removeDomain',
                            defaultMessage: 'Remove {domain}',
                          },
                          { domain }
                        )}
                      >
                        <XMarkIcon className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.workspace.portalAuthTab.noDomainsYetAdd"
                    defaultMessage="No domains yet. Add one to grant access to everyone with a verified address at that domain."
                  />
                </p>
              )}
            </div>
          </SettingsCard>

          <PortalInvitesSection />

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.workspace.portalAuthTab.allowedSegments',
              defaultMessage: 'Allowed segments',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.workspace.portalAuthTab.membersOfTheseSegments',
              defaultMessage:
                'Members of these segments can view the portal. Segments are defined on the Users page.',
            })}
          >
            {segmentsQuery.isLoading ? (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.portalAuthTab.loadingSegments"
                  defaultMessage="Loading segments…"
                />
              </p>
            ) : segmentsQuery.isError ? (
              <p className="text-xs text-destructive">
                <FormattedMessage
                  id="admin.settings.workspace.portalAuthTab.couldNotLoadSegments"
                  defaultMessage="Could not load segments. Reload the page to try again."
                />
              </p>
            ) : (segmentsQuery.data ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.portalAuthTab.noSegmentsDefinedYet"
                  defaultMessage="No segments defined yet. Create segments on the Users page."
                />
              </p>
            ) : (
              <div className="space-y-3">
                <SegmentMultiSelect
                  segments={segmentsQuery.data ?? []}
                  value={allowedSegmentIds}
                  onChange={(next) => {
                    applyAccess(
                      visibilityRef.current,
                      allowedDomainsRef.current,
                      widgetSignInRef.current,
                      next
                    )
                  }}
                  disabled={isAccessBusy}
                />
                {allowedSegmentIds.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.workspace.portalAuthTab.segmentMembers"
                      defaultMessage={
                        'Members of {count, plural, one {# selected segment} other {# selected segments}} can access this portal.'
                      }
                      values={{ count: allowedSegmentIds.length }}
                    />
                  </p>
                )}
              </div>
            )}
          </SettingsCard>

          <SettingsCard>
            <SettingRow
              label={intl.formatMessage({
                id: 'admin.settings.workspace.portalAuthTab.widgetSignIn',
                defaultMessage: 'Widget sign-in',
              })}
              description={intl.formatMessage({
                id: 'admin.settings.workspace.portalAuthTab.letUsersSignedIn',
                defaultMessage:
                  'Let users signed in through the widget continue in the full portal.',
              })}
              htmlFor="widget-signin-toggle"
              className="py-0"
              control={
                <Switch
                  id="widget-signin-toggle"
                  checked={widgetSignIn}
                  onCheckedChange={(checked) => {
                    applyAccess(visibilityRef.current, allowedDomainsRef.current, checked)
                  }}
                  disabled={isAccessBusy}
                />
              }
            />
          </SettingsCard>
        </>
      )}

      <PortalPrivacyDialog
        open={dialogOpen}
        onOpenChange={handleCancelDialog}
        onConfirm={handleConfirmPrivate}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// PortalInvitesSection
// ---------------------------------------------------------------------------

/**
 * Compact summary of portal invitations rendered inside the Portal Visibility
 * card. The full list (resend / revoke / copy-link / status filter) lives on
 * /admin/users?invites=pending — this section just shows counts and CTAs:
 *  - [+ Invite people] opens the same dialog that the Invitations view uses
 *  - [Manage invites →] deep-links to the full management view
 *
 * Keeping send-in-place + manage-elsewhere means an admin who just wants to
 * fire off invitations doesn't have to leave the Portal settings page, while
 * the cluttered per-row controls live in their natural home next to People.
 */
function PortalInvitesSection() {
  const intl = useIntl()
  const portal = usePortalInvites()
  const totalCount = portal.invites.length

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.workspace.portalAuthTab.emailInvites',
        defaultMessage: 'Email invites',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.workspace.portalAuthTab.inviteUsersByEmail',
        defaultMessage: 'Invite users by email. They get a magic link to sign in.',
      })}
      action={
        <Button type="button" size="sm" variant="outline" onClick={portal.openDialog}>
          <PlusIcon className="me-1.5 h-3.5 w-3.5" />
          <FormattedMessage
            id="admin.settings.workspace.portalAuthTab.inviteUsers"
            defaultMessage="Invite users"
          />
        </Button>
      }
    >
      <div className="space-y-3">
        <InviteSummary
          loading={portal.isLoading}
          totalCount={totalCount}
          pendingCount={portal.pendingCount}
          acceptedCount={portal.acceptedCount}
        />

        {/* Inline success summary after a send — modal closes, this fades. */}
        {portal.lastSentSummary && (
          <AreaMessages area="adminPeople">
            <InviteSentNotice sent={portal.lastSentSummary} />
          </AreaMessages>
        )}
      </div>

      <AreaMessages area="adminPeople">
        <InvitePeopleDialog
          open={portal.dialogOpen}
          onOpenChange={portal.onOpenChange}
          emailsInput={portal.emailsInput}
          messageInput={portal.messageInput}
          emailError={portal.emailError}
          batchResults={portal.batchResults}
          sendBusy={portal.sendBusy}
          onEmailsChange={portal.onEmailsChange}
          onMessageChange={portal.onMessageChange}
          onSend={portal.onSend}
        />
      </AreaMessages>
    </SettingsCard>
  )
}

/**
 * One-line summary + Manage link. Splits the load state and the populated
 * state so the layout doesn't jitter once counts arrive.
 */
function InviteSummary({
  loading,
  totalCount,
  pendingCount,
  acceptedCount,
}: {
  loading: boolean
  totalCount: number
  pendingCount: number
  acceptedCount: number
}) {
  const intl = useIntl()
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
        <span>
          <FormattedMessage
            id="admin.settings.workspace.portalAuthTab.loadingInvites"
            defaultMessage="Loading invites…"
          />
        </span>
      </div>
    )
  }

  if (totalCount === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.portalAuthTab.noInvitesSentYet"
          defaultMessage="No invites sent yet. Use Invite users to send the first one."
        />
      </p>
    )
  }

  const summary = [
    pendingCount > 0
      ? intl.formatMessage(
          {
            id: 'admin.settings.workspace.portalAuthTab.pendingCount',
            defaultMessage: '{count} pending',
          },
          { count: pendingCount }
        )
      : null,
    acceptedCount > 0
      ? intl.formatMessage(
          {
            id: 'admin.settings.workspace.portalAuthTab.acceptedCount',
            defaultMessage: '{count} accepted',
          },
          { count: acceptedCount }
        )
      : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground">
        {summary ||
          intl.formatMessage(
            {
              id: 'admin.settings.workspace.portalAuthTab.inviteCount',
              defaultMessage: '{count, plural, one {# invite} other {# invites}}',
            },
            { count: totalCount }
          )}
      </p>
      <Link
        to="/admin/users"
        search={{ invites: 'pending' as const }}
        className={`${INLINE_LINK} inline-flex items-center gap-1 text-xs`}
      >
        <FormattedMessage
          id="admin.settings.workspace.portalAuthTab.manageInvites"
          defaultMessage="Manage invites"
        />
        <ArrowRightIcon className="rtl:-scale-x-100 h-3 w-3" />
      </Link>
    </div>
  )
}
