import { FormattedMessage, useIntl } from 'react-intl'
import { Fragment, lazy, Suspense, useState, useEffect, useMemo } from 'react'
import {
  type ColumnDef,
  type FilterFn,
  columnFilteringFeature,
  createFilteredRowModel,
  globalFilteringFeature,
  metaHelper,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { useSuspenseQuery } from '@tanstack/react-query'
import { settingsQueries } from '@/lib/client/queries/settings'
import { EnvelopeIcon, PlusIcon } from '@heroicons/react/24/solid'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { NUMERIC_DATE_TIME, useLocalDateFormatter } from '@/components/ui/local-date'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { SearchInput } from '@/components/shared/search-input'
import { FormError } from '@/components/shared/form-error'
import { CopyButton } from '@/components/shared/copy-button'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Button } from '@/components/ui/button'
import {
  type PendingInvitation,
  getExpiryText,
  InviteDate,
  InvitationActions,
  InviteLinkRow,
} from '@/components/admin/settings/team/pending-invitations'
import { MemberActions } from '@/components/admin/settings/team/member-actions'
import { CloudOwnershipActions } from '@/components/admin/settings/team/cloud-ownership-actions'
import { seatInviteBlocked } from '@/components/admin/settings/team/seat-usage'
import type { UserId, PrincipalId } from '@quackback/ids'
import { isAdmin } from '@/lib/shared/roles'
import {
  usePermissions,
  useSessionContext,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'
import { SYSTEM_ROLES, SYSTEM_ROLE_PERMISSIONS } from '@/lib/shared/permissions'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'

// Loads the first time it opens, not with the roster.
const AddPeopleDialog = lazy(() =>
  import('@/components/admin/settings/team/add-people-dialog').then((m) => ({
    default: m.AddPeopleDialog,
  }))
)

// Discriminated union: each row is either a member or an invitation
type TeamRow =
  | {
      type: 'member'
      id: string
      name: string
      email: string | null
      role: string
      /** Resolved workspace assignment (preset or custom) for display. */
      assignedRole: { id: string; key: string; name: string; isSystem: boolean } | null
      userId: UserId | null
      principalId: PrincipalId
      /** ISO 8601 from the server; null when the user has never
       *  signed in (or all sessions have aged out). Rendered as
       *  "2 hours ago" / "Never" in the table. */
      lastSignInAt: string | null
    }
  | {
      type: 'invitation'
      id: string
      name: string | null
      email: string
      role: string | null
      roleName?: string | null
      createdAt: string
      lastSentAt: string | null
      expiresAt: string
    }

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  columnMeta: metaHelper<{ className?: string }>(),
})

/**
 * One badge for both layouts: the resolved workspace assignment's name when
 * one exists (presets show Owner/Manager etc., matching the roles tab), the
 * legacy role text otherwise.
 */
function roleBadge(r: TeamRow, role: string, extra = '') {
  const assigned = r.type === 'member' ? r.assignedRole : null
  const inviteRoleName = r.type === 'invitation' ? r.roleName : null
  // The legacy role key (admin, member) reads as a name: sentence case.
  const label = assigned?.name ?? inviteRoleName ?? role.charAt(0).toUpperCase() + role.slice(1)
  return (
    // Role names are written by the workspace, so they read in their own direction.
    <Badge variant="secondary" className={extra} dir="auto">
      {label}
    </Badge>
  )
}

const teamFilterFn: FilterFn<typeof features, TeamRow> = (row, _columnId, filterValue: string) => {
  const query = filterValue.toLowerCase()
  const r = row.original
  const name = r.type === 'member' ? r.name : r.name || ''
  return (
    name.toLowerCase().includes(query) ||
    (r.email?.toLowerCase().includes(query) ?? false) ||
    (r.role?.toLowerCase().includes(query) ?? false)
  )
}

/**
 * A member's last sign-in as days ago, or the date once it is a month old.
 * The date formats in this leaf, so the switch from the first-render format to
 * the viewer's after hydration re-renders only these labels, not the table.
 */
function SignInLabel({
  at,
  prefix = '',
  withTitle = false,
}: {
  at: string
  prefix?: string
  withTitle?: boolean
}) {
  const formatDate = useLocalDateFormatter()
  const date = new Date(at)
  // Days-ago is enough granularity for a team list; the audit
  // log has the timestamp if anyone needs the exact moment.
  const daysAgo = Math.floor((Date.now() - date.getTime()) / (24 * 60 * 60 * 1000))
  const intl = useIntl()
  const label =
    daysAgo === 0
      ? intl.formatMessage({
          id: 'admin.settings.workspace.membersTab.today',
          defaultMessage: 'Today',
        })
      : daysAgo === 1
        ? intl.formatMessage({
            id: 'admin.settings.workspace.membersTab.yesterday',
            defaultMessage: 'Yesterday',
          })
        : daysAgo < 30
          ? intl.formatMessage(
              { id: 'admin.settings.workspace.membersTab.daysAgo', defaultMessage: '{days}d ago' },
              { days: daysAgo }
            )
          : formatDate(date)
  return (
    <span title={withTitle ? formatDate(date, NUMERIC_DATE_TIME) : undefined}>
      {prefix}
      {label}
    </span>
  )
}

interface MembersTabProps {
  currentMember: { id: PrincipalId; role: 'admin' | 'member'; userId: UserId }
  /**
   * Holds member.manage: may add people, change roles, remove teammates and
   * resend or cancel invitations, as the server functions behind them allow.
   */
  canManageMembers: boolean
  /** Starts the roster filtered, as a teammate search result opens it. */
  initialSearch?: string
}

/**
 * Whether the viewer gets the actions menu on a teammate's row: never on their
 * own, only with member.manage, and on an admin's row only as an admin (the
 * server's grant ceiling, role.grants.ts).
 */
function canActOnMember(
  row: { principalId: string; role: string },
  viewerId: string,
  viewerIsAdmin: boolean,
  canManageMembers: boolean
): boolean {
  return canManageMembers && row.principalId !== viewerId && (viewerIsAdmin || !isAdmin(row.role))
}

/** The teammate roster + pending invitations (the Members tab of Members & Teams). */
export function MembersTab({ currentMember, canManageMembers, initialSearch }: MembersTabProps) {
  const intl = useIntl()
  const session = useSessionContext()
  const workspaceName = useWorkspaceSettings()?.name
  const teamDataQuery = useSuspenseQuery(settingsQueries.teamMembersAndInvitations())
  const { members, avatarMap, formattedInvitations, seatUsage } = teamDataQuery.data

  const [search, setSearch] = useState(initialSearch ?? '')
  // A new teammate link (Ctrl+K, history) replaces the filter while open.
  const [linked, setLinked] = useState(initialSearch)
  if (linked !== initialSearch) {
    setLinked(initialSearch)
    setSearch(initialSearch ?? '')
  }
  const [showAddPeople, setShowAddPeople] = useState(false)
  const addPeopleOpened = useOpenedOnce(showAddPeople)
  const [error, setError] = useState<string | null>(null)
  const [inviteLinkMap, setInviteLinkMap] = useState<Record<string, string>>({})

  // Local invitation state for optimistic updates
  const [invitations, setInvitations] = useState<PendingInvitation[]>(formattedInvitations)
  useEffect(() => {
    setInvitations(formattedInvitations)
  }, [formattedInvitations])

  const inviteBlocked = seatInviteBlocked(seatUsage)
  const seatDescription =
    seatUsage?.limit != null
      ? intl.formatMessage(
          {
            id: 'admin.settings.workspace.membersTab.seatUsage',
            defaultMessage:
              '{used} of {limit, plural, one {# seat} other {# seats}}{blocked, select, yes {. Upgrade to add more people.} other {}}',
          },
          { used: seatUsage.used, limit: seatUsage.limit, blocked: inviteBlocked ? 'yes' : 'no' }
        )
      : null

  const adminCount = members.filter((m) => isAdmin(m.role)).length
  const isLastAdmin = adminCount <= 1
  const isCurrentUserAdmin = isAdmin(currentMember.role)
  // The legacy Admin action grants the Owner preset. The server checks
  // both the tier and all of its permissions for promotions and invitations.
  const permissions = usePermissions()
  const canGrantAdmin =
    isCurrentUserAdmin &&
    SYSTEM_ROLE_PERMISSIONS[SYSTEM_ROLES.OWNER].every((p) => permissions.has(p))

  // Merge members + invitations into a unified list (members first)
  const data = useMemo<TeamRow[]>(() => {
    const memberRows: TeamRow[] = members.map((m) => ({
      type: 'member' as const,
      id: m.id,
      name: m.userName,
      email: m.userEmail,
      role: m.role,
      assignedRole: m.assignedRole,
      userId: m.userId,
      principalId: m.id,
      lastSignInAt: m.lastSignInAt,
    }))
    const invitationRows: TeamRow[] = invitations.map((inv) => ({
      type: 'invitation' as const,
      id: inv.id,
      name: inv.name,
      email: inv.email,
      role: inv.role,
      roleName: inv.roleName,
      createdAt: inv.createdAt,
      lastSentAt: inv.lastSentAt,
      expiresAt: inv.expiresAt,
    }))
    return [...memberRows, ...invitationRows]
  }, [members, invitations])

  const handleResent = (id: string, lastSentAt: string) => {
    setInvitations((prev) => prev.map((inv) => (inv.id === id ? { ...inv, lastSentAt } : inv)))
  }

  const handleCancelled = (id: string) => {
    setInvitations((prev) => prev.filter((inv) => inv.id !== id))
  }

  const handleInviteLink = (id: string, link: string) => {
    setInviteLinkMap((prev) => ({ ...prev, [id]: link }))
  }

  const columns = useMemo<ColumnDef<typeof features, TeamRow>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) =>
          `${row.type === 'member' ? row.name : row.name || ''} ${row.email || ''} ${row.role || ''}`,
        header: intl.formatMessage({
          id: 'admin.settings.workspace.membersTab.columnName',
          defaultMessage: 'Name',
        }),
        cell: ({ row }) => {
          const r = row.original
          if (r.type === 'member') {
            const avatarUrl = r.userId ? avatarMap[r.userId] : null
            const isCurrentUser = r.principalId === currentMember.id
            return (
              <div className="flex items-center gap-3">
                <Avatar src={avatarUrl} name={r.name} />
                <div className="min-w-0">
                  <p className="font-medium text-foreground truncate">
                    <span dir="auto">{r.name}</span>
                    {isCurrentUser && (
                      <span className="ms-2 text-xs text-muted-foreground">
                        <FormattedMessage
                          id="admin.settings.workspace.membersTab.you"
                          defaultMessage="(you)"
                        />
                      </span>
                    )}
                  </p>
                  {r.email && (
                    <p dir="auto" className="text-sm text-muted-foreground truncate">
                      {r.email}
                    </p>
                  )}
                </div>
              </div>
            )
          }

          // Invitation row
          const expiry = getExpiryText(r.expiresAt, intl)
          return (
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted">
                <EnvelopeIcon className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="min-w-0">
                <p className="font-medium text-foreground truncate">
                  <span dir="auto">{r.name || r.email}</span>
                  <Badge variant="warning" className="ms-2">
                    <FormattedMessage
                      id="admin.settings.workspace.membersTab.invited"
                      defaultMessage="Invited"
                    />
                  </Badge>
                </p>
                {r.name && (
                  <p dir="auto" className="text-sm text-muted-foreground truncate">
                    {r.email}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.workspace.membersTab.sentOn"
                    defaultMessage="Sent {date}"
                    values={{ date: <InviteDate date={r.lastSentAt || r.createdAt} /> }}
                  />
                  <span className="mx-1">&middot;</span>
                  <span className={expiry.className}>{expiry.text}</span>
                </p>
              </div>
            </div>
          )
        },
      },
      {
        id: 'role',
        header: intl.formatMessage({
          id: 'admin.settings.workspace.membersTab.columnRole',
          defaultMessage: 'Role',
        }),
        meta: { className: 'w-0 whitespace-nowrap' },
        cell: ({ row }) => {
          const r = row.original
          const role = r.role || 'member'
          return roleBadge(r, role)
        },
      },
      {
        id: 'lastSignIn',
        header: intl.formatMessage({
          id: 'admin.settings.workspace.membersTab.columnLastSignIn',
          defaultMessage: 'Last sign-in',
        }),
        meta: { className: 'w-0 whitespace-nowrap text-xs text-muted-foreground' },
        cell: ({ row }) => {
          const r = row.original
          // Invitation rows have their own time info inline with the
          // name; skip the column.
          if (r.type !== 'member') return null
          if (!r.lastSignInAt)
            return (
              <span className="text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.membersTab.never"
                  defaultMessage="Never"
                />
              </span>
            )
          return <SignInLabel at={r.lastSignInAt} withTitle />
        },
      },
      {
        id: 'actions',
        header: () => (
          <span className="sr-only">
            <FormattedMessage
              id="admin.settings.workspace.membersTab.actions"
              defaultMessage="Actions"
            />
          </span>
        ),
        meta: { className: 'w-0 whitespace-nowrap' },
        cell: ({ row }) => {
          const r = row.original

          if (r.type === 'invitation') {
            if (!canManageMembers) return null
            return (
              <InvitationActions
                invitation={r}
                onResent={handleResent}
                onCancelled={handleCancelled}
                onError={setError}
                onInviteLink={handleInviteLink}
              />
            )
          }

          // Member row
          if (!canActOnMember(r, currentMember.id, isCurrentUserAdmin, canManageMembers)) {
            return null
          }

          return (
            <div className="flex justify-end">
              <MemberActions
                principalId={r.principalId}
                userId={r.userId}
                memberName={
                  r.name ||
                  r.email ||
                  intl.formatMessage({
                    id: 'admin.settings.workspace.teamDialog.unnamed',
                    defaultMessage: 'Unnamed',
                  })
                }
                memberRole={r.role as 'admin' | 'member'}
                assignedRoleId={r.assignedRole?.id ?? null}
                isLastAdmin={isLastAdmin && isAdmin(r.role)}
                canGrantAdmin={canGrantAdmin}
              />
            </div>
          )
        },
      },
    ],
    [
      avatarMap,
      currentMember.id,
      isCurrentUserAdmin,
      canGrantAdmin,
      isLastAdmin,
      canManageMembers,
      intl,
    ]
  )

  const table = useTable({
    features,
    data,
    columns,
    globalFilterFn: teamFilterFn,
    state: { globalFilter: search },
    onGlobalFilterChange: setSearch,
    getRowId: (row) => row.id,
  })

  return (
    <div className="space-y-6">
      {error && <FormError message={error} />}

      <CloudOwnershipActions
        sessionEmail={session?.user?.email ?? null}
        memberEmails={members
          .map((member) => member.userEmail)
          .filter((email): email is string => Boolean(email))}
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[220px] flex-1 sm:max-w-md">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={intl.formatMessage({
              id: 'admin.settings.workspace.membersTab.searchByNameEmail',
              defaultMessage: 'Search by name, email or role…',
            })}
          />
        </div>
        {seatDescription && (
          <span className="text-[13px] text-muted-foreground">{seatDescription}</span>
        )}
        {canManageMembers && (
          <Button size="sm" className="ms-auto" onClick={() => setShowAddPeople(true)}>
            <PlusIcon className="h-4 w-4" />
            <FormattedMessage
              id="admin.settings.workspace.membersTab.addPeople"
              defaultMessage="Add people"
            />
          </Button>
        )}
      </div>

      <SettingsCard flush>
        {/* md+: standard table */}
        <div className="hidden md:block">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead key={header.id} className={header.column.columnDef.meta?.className}>
                      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell
                    colSpan={columns.length}
                    className="h-24 text-center text-muted-foreground"
                  >
                    {data.length === 0
                      ? intl.formatMessage({
                          id: 'admin.settings.workspace.membersTab.noMembers',
                          defaultMessage: 'No team members yet',
                        })
                      : intl.formatMessage({
                          id: 'admin.settings.workspace.membersTab.noResults',
                          defaultMessage: 'No results found',
                        })}
                  </TableCell>
                </TableRow>
              ) : (
                table.getRowModel().rows.map((row) => {
                  const r = row.original
                  const inviteLink = r.type === 'invitation' ? inviteLinkMap[r.id] : undefined

                  return (
                    <Fragment key={row.id}>
                      <TableRow>
                        {row.getAllCells().map((cell) => (
                          <TableCell
                            key={cell.id}
                            className={cell.column.columnDef.meta?.className}
                          >
                            <table.FlexRender cell={cell} />
                          </TableCell>
                        ))}
                      </TableRow>
                      {inviteLink && <InviteLinkRow link={inviteLink} colSpan={columns.length} />}
                    </Fragment>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>

        {/* below md: stacked member cards */}
        <div className="md:hidden divide-y divide-border/50">
          {table.getRowModel().rows.length === 0 ? (
            <p className="h-24 flex items-center justify-center text-muted-foreground text-sm">
              {data.length === 0
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.membersTab.noMembers',
                    defaultMessage: 'No team members yet',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.workspace.membersTab.noResults',
                    defaultMessage: 'No results found',
                  })}
            </p>
          ) : (
            table.getRowModel().rows.map((row) => {
              const r = row.original
              const inviteLink = r.type === 'invitation' ? inviteLinkMap[r.id] : undefined
              const role = r.role || 'member'
              const isCurrentUser = r.type === 'member' && r.principalId === currentMember.id
              const showActions =
                r.type === 'invitation'
                  ? canManageMembers
                  : canActOnMember(r, currentMember.id, isCurrentUserAdmin, canManageMembers)

              return (
                <Fragment key={row.id}>
                  <div className="p-4 space-y-3">
                    {/* Primary identifier */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {r.type === 'member' ? (
                          <Avatar src={r.userId ? avatarMap[r.userId] : null} name={r.name} />
                        ) : (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted">
                            <EnvelopeIcon className="h-4 w-4 text-muted-foreground" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="font-medium text-sm truncate">
                            {r.type === 'member' ? r.name : r.name || r.email}
                            {isCurrentUser && (
                              <span className="ms-2 text-xs text-muted-foreground">
                                <FormattedMessage
                                  id="admin.settings.workspace.membersTab.you2"
                                  defaultMessage="(you)"
                                />
                              </span>
                            )}
                            {r.type === 'invitation' && (
                              <Badge variant="warning" className="ms-2">
                                <FormattedMessage
                                  id="admin.settings.workspace.membersTab.invited2"
                                  defaultMessage="Invited"
                                />
                              </Badge>
                            )}
                          </p>
                          {r.email && (
                            <p className="text-xs text-muted-foreground truncate">{r.email}</p>
                          )}
                        </div>
                      </div>
                      {roleBadge(r, role, 'shrink-0')}
                    </div>

                    {/* Secondary: last sign-in or invite expiry */}
                    {r.type === 'member' && (
                      <p className="text-xs text-muted-foreground">
                        {r.lastSignInAt ? (
                          <SignInLabel
                            at={r.lastSignInAt}
                            prefix={intl.formatMessage({
                              id: 'admin.settings.workspace.membersTab.lastSignInPrefix',
                              defaultMessage: 'Last sign-in: ',
                            })}
                          />
                        ) : (
                          intl.formatMessage({
                            id: 'admin.settings.workspace.membersTab.neverSignedIn',
                            defaultMessage: 'Never signed in',
                          })
                        )}
                      </p>
                    )}
                    {r.type === 'invitation' && (
                      <p className="text-xs text-muted-foreground">
                        <FormattedMessage
                          id="admin.settings.workspace.membersTab.sentOn"
                          defaultMessage="Sent {date}"
                          values={{ date: <InviteDate date={r.lastSentAt || r.createdAt} /> }}
                        />
                        <span className="mx-1">&middot;</span>
                        <span className={getExpiryText(r.expiresAt, intl).className}>
                          {getExpiryText(r.expiresAt, intl).text}
                        </span>
                      </p>
                    )}

                    {/* Actions */}
                    {showActions && (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        {r.type === 'invitation' ? (
                          <InvitationActions
                            invitation={r}
                            onResent={handleResent}
                            onCancelled={handleCancelled}
                            onError={setError}
                            onInviteLink={handleInviteLink}
                          />
                        ) : (
                          <MemberActions
                            principalId={r.principalId}
                            userId={r.userId}
                            memberName={
                              r.name ||
                              r.email ||
                              intl.formatMessage({
                                id: 'admin.settings.workspace.teamDialog.unnamed',
                                defaultMessage: 'Unnamed',
                              })
                            }
                            memberRole={r.role as 'admin' | 'member'}
                            assignedRoleId={r.assignedRole?.id ?? null}
                            isLastAdmin={isLastAdmin && isAdmin(r.role)}
                            canGrantAdmin={canGrantAdmin}
                          />
                        )}
                      </div>
                    )}

                    {inviteLink && (
                      <div className="flex items-center gap-2 rounded-lg border bg-muted/50 p-2">
                        <code className="flex-1 truncate text-xs">{inviteLink}</code>
                        <CopyButton value={inviteLink} variant="ghost" size="sm" />
                      </div>
                    )}
                  </div>
                </Fragment>
              )
            })
          )}
        </div>
      </SettingsCard>

      {/* An owner on their own: say what a teammate is for, beside the one way to add one. */}
      {canManageMembers && !inviteBlocked && !search && data.length === 1 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-sm">
          <p className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.membersTab.justYou"
              defaultMessage="It’s just you so far. Add a teammate to share replying to customers and triaging feedback."
            />
          </p>
          <Button size="sm" variant="outline" onClick={() => setShowAddPeople(true)}>
            <PlusIcon className="h-4 w-4" />
            <FormattedMessage
              id="admin.settings.workspace.membersTab.addPeople"
              defaultMessage="Add people"
            />
          </Button>
        </div>
      )}

      {canManageMembers && addPeopleOpened && (
        <Suspense fallback={null}>
          <AddPeopleDialog
            open={showAddPeople}
            onOpenChange={setShowAddPeople}
            canGrantAdmin={canGrantAdmin}
            workspaceName={workspaceName}
          />
        </Suspense>
      )}
    </div>
  )
}
