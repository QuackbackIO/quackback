import { useIntl } from 'react-intl'
import { lazy, Suspense, useState } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { UsersLayout } from '@/components/admin/users/users-layout'
import { UsersSegmentNav } from '@/components/admin/users/users-segment-nav'
import { UsersList } from '@/components/admin/users/users-list'
import { InvitationsView } from '@/components/admin/users/invitations-view'
import { useUsersFilters } from '@/components/admin/users/use-users-filters'
import { usePortalInvites } from '@/components/admin/users/use-portal-invites'
import { Route as UsersRoute } from '@/routes/admin/users'
import {
  usePortalUsers,
  useUserDetail,
  useTotalUserCount,
  flattenUsers,
} from '@/lib/client/hooks/use-users-queries'
import { useRemovePortalUser } from '@/lib/client/mutations'
import { useAdminSegments, type SegmentListItem } from '@/lib/client/hooks/use-segments-queries'
import { useUserAttributes } from '@/lib/client/hooks/use-user-attributes-queries'
import { useCompanyAttributes } from '@/lib/client/hooks/use-company-attributes-queries'
import {
  useCreateSegment,
  useUpdateSegment,
  useDeleteSegment,
  useEvaluateSegment,
} from '@/lib/client/mutations'
import type { SegmentFormValues, RuleCondition } from '@/components/admin/segments/segment-form'
import {
  getAutoColor,
  serializeCondition,
  deserializeCondition,
} from '@/components/admin/segments/segment-utils'
import { companiesDirectoryQueries } from '@/lib/client/queries/companies-directory'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { toastError } from '@/lib/client/error-notice'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'
import type { PrincipalId, SegmentId } from '@quackback/ids'
import type { SegmentCondition } from '@/lib/shared/db-types'

// The segment rule builder and the new-person form load the first time one of
// their dialogs opens, not with the page.
const SegmentFormDialog = lazy(() =>
  import('@/components/admin/segments/segment-form').then((m) => ({
    default: m.SegmentFormDialog,
  }))
)
const NewPersonDialog = lazy(() =>
  import('@/components/admin/users/new-person-dialog').then((m) => ({
    default: m.NewPersonDialog,
  }))
)

// React.lazy remembers a rejected import. Keep the same views across renders,
// but let a remount after a route error try the interrupted download again.
function createUserViews() {
  return {
    UserDetail: lazy(() =>
      import('@/components/admin/users/user-detail').then((m) => ({ default: m.UserDetail }))
    ),
    CompaniesView: lazy(() =>
      import('@/components/admin/users/companies-view').then((m) => ({ default: m.CompaniesView }))
    ),
    CompanyDetail: lazy(() =>
      import('@/components/admin/users/company-detail').then((m) => ({ default: m.CompanyDetail }))
    ),
  }
}

interface UsersContainerProps {
  currentMemberRole: string
}

export function UsersContainer({ currentMemberRole }: UsersContainerProps) {
  const intl = useIntl()
  const [{ UserDetail, CompaniesView, CompanyDetail }] = useState(createUserViews)
  // URL-based filter state
  const {
    filters,
    setFilters,
    clearFilters,
    selectedUserId,
    setSelectedUserId,
    selectedCompanyId,
    setSelectedCompanyId,
    hasActiveFilters,
  } = useUsersFilters()

  // The `?invites=<status>` param flips the entire main pane to the
  // Invitations view. Reading it via the route's typed search keeps
  // navigation in sync with the URL without an effect.
  const search = UsersRoute.useSearch()
  const invitesStatus = search.invites
  const inInvitesMode = !!invitesStatus

  // Each control and read follows the permission its server function checks.
  const canManagePeople = usePermission(PERMISSIONS.PEOPLE_MANAGE)
  const canManageCompanies = usePermission(PERMISSIONS.COMPANY_MANAGE)
  const canReadInvites = usePermission(PERMISSIONS.SETTINGS_MANAGE)

  // Total pending-invite count powers the badge on the segment-nav entry.
  // Pulled at the container level so we don't have to drill into the
  // invitations view to read it. The server fn needs settings.manage and
  // would 403 on every /admin/users mount for anyone else.
  const { pendingCount: invitesPendingCount } = usePortalInvites({
    enabled: canReadInvites,
  })

  // Server state - Users list (with infinite query for pagination). The route
  // loader prefetches the default/unfiltered dataset into this same infinite
  // cache (QC-1: one shared query definition), so the first paint reads warm
  // data and mutations that invalidate usersKeys reach what the list renders.
  const {
    data: usersData,
    isLoading,
    isFetchingNextPage: isLoadingMore,
    hasNextPage: hasMore,
    fetchNextPage,
  } = usePortalUsers({ filters })

  const users = flattenUsers(usersData)

  // Server state - Selected user detail
  const { data: selectedUser, isLoading: isLoadingUser } = useUserDetail({
    principalId: selectedUserId as PrincipalId | null,
  })

  // Lifecycle view counts (always unfiltered, for the nav labels)
  const { data: totalUserCount } = useTotalUserCount()
  const { data: totalLeadCount } = useTotalUserCount('leads')
  const inLeadsMode = filters.lifecycle === 'leads'
  const inCompaniesMode = filters.lifecycle === 'companies'

  // Companies directory (the Companies lifecycle tab). Fetched only for a
  // viewer holding company.view, which its server fns check.
  const companiesEnabled = usePermission(PERMISSIONS.COMPANY_VIEW)
  const {
    data: companyPages,
    isLoading: isLoadingCompanies,
    isFetchingNextPage: isLoadingMoreCompanies,
    hasNextPage: hasMoreCompanies,
    fetchNextPage: fetchMoreCompanies,
  } = useInfiniteQuery({
    ...companiesDirectoryQueries.page(filters.search, filters.companyAttrs),
    enabled: companiesEnabled,
  })
  const companies = companyPages?.pages.flatMap((p) => p.items)
  const { data: companyCount } = useQuery({
    ...companiesDirectoryQueries.count(),
    enabled: companiesEnabled,
  })

  // Segments data
  const { data: segments, isLoading: isLoadingSegments } = useAdminSegments()
  const { data: customAttributes } = useUserAttributes()
  const { data: companyAttributes } = useCompanyAttributes()

  // Segment mutations
  const createSegment = useCreateSegment()
  const updateSegment = useUpdateSegment()
  const deleteSegment = useDeleteSegment()
  const evaluateSegment = useEvaluateSegment()

  // User mutations
  const removePortalUser = useRemovePortalUser(
    intl.formatMessage({
      id: 'admin.people.detail.removeFromPortalFailed',
      defaultMessage: 'Failed to remove portal user',
    })
  )

  // Segment dialog state
  const [createOpen, setCreateOpen] = useState(false)
  // "New user" (ad-hoc contact) dialog state
  const [newPersonOpen, setNewPersonOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<SegmentListItem | null>(null)
  // Each dialog mounts on its first open and stays mounted, so closing it
  // still animates.
  const newPersonOpened = useOpenedOnce(newPersonOpen)
  const segmentFormOpened = useOpenedOnce(createOpen || !!editTarget)
  const [deleteTarget, setDeleteTarget] = useState<SegmentListItem | null>(null)
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null)

  // Handlers
  const handleLoadMore = () => {
    if (hasMore && !isLoadingMore) {
      fetchNextPage()
    }
  }

  const handleRemoveUser = () => {
    if (!selectedUserId) return
    removePortalUser.mutate(selectedUserId as PrincipalId, {
      onSuccess: () => {
        setSelectedUserId(null)
      },
    })
  }

  const handleSelectSegment = (segmentId: string, shiftKey: boolean) => {
    const currentIds = filters.segmentIds ?? []
    // Segments are populated by identified users, so selecting one always
    // returns to the users view (leads can't be segment members).
    if (shiftKey) {
      // Shift-click: toggle the segment in/out of multi-selection
      const isSelected = currentIds.includes(segmentId)
      const newIds = isSelected
        ? currentIds.filter((id) => id !== segmentId)
        : [...currentIds, segmentId]
      setFilters({ segmentIds: newIds.length > 0 ? newIds : undefined, lifecycle: undefined })
    } else {
      // Normal click: replace selection with just this segment (or deselect if already sole selection)
      const isSoleSelection = currentIds.length === 1 && currentIds[0] === segmentId
      setFilters({ segmentIds: isSoleSelection ? undefined : [segmentId], lifecycle: undefined })
    }
  }

  const handleClearSegments = () => {
    setFilters({ segmentIds: undefined })
  }

  const handleCreateSegment = async (values: SegmentFormValues) => {
    const segmentIndex = segments?.length ?? 0
    await createSegment.mutateAsync({
      name: values.name,
      slug: values.slug,
      description: values.description || undefined,
      type: values.type,
      color: getAutoColor(segmentIndex),
      rules:
        values.type === 'dynamic' && values.rules.conditions.length > 0
          ? {
              match: values.rules.match,
              conditions: values.rules.conditions.map((c) =>
                serializeCondition(c, customAttributes, companyAttributes)
              ),
            }
          : undefined,
      // Always auto-evaluate hourly for dynamic segments
      evaluationSchedule:
        values.type === 'dynamic' ? { enabled: true, pattern: '0 * * * *' } : undefined,
    })
    setCreateOpen(false)
  }

  const handleUpdateSegment = async (values: SegmentFormValues) => {
    if (!editTarget) return
    await updateSegment.mutateAsync({
      segmentId: editTarget.id as SegmentId,
      name: values.name,
      slug: values.slug,
      description: values.description || null,
      rules:
        editTarget.type === 'dynamic'
          ? values.rules.conditions.length > 0
            ? {
                match: values.rules.match,
                conditions: values.rules.conditions.map((c) =>
                  serializeCondition(c, customAttributes, companyAttributes)
                ),
              }
            : null
          : undefined,
      // Always auto-evaluate hourly for dynamic segments
      evaluationSchedule:
        editTarget.type === 'dynamic' ? { enabled: true, pattern: '0 * * * *' } : undefined,
    })
    setEditTarget(null)
  }

  const handleDeleteSegment = async () => {
    if (!deleteTarget) return
    try {
      await deleteSegment.mutateAsync(deleteTarget.id as SegmentId)
    } catch (error) {
      // The confirm dialog stays open; the toast says why, such as the
      // boards whose access still depends on the segment.
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.people.container.deleteFailed',
          defaultMessage: "Couldn't delete the segment",
        })
      )
      return
    }
    // Remove from selection if it was selected
    const currentIds = filters.segmentIds ?? []
    if (currentIds.includes(deleteTarget.id)) {
      const newIds = currentIds.filter((id) => id !== deleteTarget.id)
      setFilters({ segmentIds: newIds.length > 0 ? newIds : undefined })
    }
    setDeleteTarget(null)
  }

  const handleEvaluateSegment = async (segmentId: string) => {
    setEvaluatingId(segmentId)
    try {
      await evaluateSegment.mutateAsync(segmentId as SegmentId)
    } finally {
      setEvaluatingId(null)
    }
  }

  return (
    <>
      <UsersLayout
        segmentNav={
          <UsersSegmentNav
            segments={segments}
            isLoading={isLoadingSegments}
            selectedSegmentIds={filters.segmentIds ?? []}
            onSelectSegment={handleSelectSegment}
            onClearSegments={handleClearSegments}
            totalUserCount={totalUserCount ?? 0}
            onCreateSegment={() => setCreateOpen(true)}
            onEditSegment={setEditTarget}
            onDeleteSegment={setDeleteTarget}
            onEvaluateSegment={handleEvaluateSegment}
            isEvaluating={evaluatingId}
            inInvitesMode={inInvitesMode}
            invitesPendingCount={invitesPendingCount}
            inLeadsMode={inLeadsMode}
            totalLeadCount={totalLeadCount}
            inCompaniesMode={inCompaniesMode}
            totalCompanyCount={companyCount}
          />
        }
      >
        {inInvitesMode ? (
          <InvitationsView status={invitesStatus ?? 'pending'} />
        ) : inCompaniesMode ? (
          <Suspense fallback={null}>
            {selectedCompanyId ? (
              <CompanyDetail
                companyId={selectedCompanyId}
                onClose={() => setSelectedCompanyId(null)}
                canManage={canManageCompanies}
              />
            ) : (
              <CompaniesView
                companies={companies}
                isLoading={isLoadingCompanies}
                hasMore={!!hasMoreCompanies}
                isLoadingMore={isLoadingMoreCompanies}
                onLoadMore={() => fetchMoreCompanies()}
                totalCount={companyCount}
                search={filters.search}
                onSearchChange={(value) => setFilters({ search: value })}
                companyAttrs={filters.companyAttrs}
                onCompanyAttrsChange={(encoded) => setFilters({ companyAttrs: encoded })}
                onSelectCompany={setSelectedCompanyId}
                canManage={canManageCompanies}
              />
            )}
          </Suspense>
        ) : selectedUserId ? (
          <Suspense fallback={null}>
            <UserDetail
              user={selectedUser ?? null}
              isLoading={isLoadingUser}
              onClose={() => setSelectedUserId(null)}
              onRemoveUser={handleRemoveUser}
              isRemovePending={removePortalUser.isPending}
              currentMemberRole={currentMemberRole}
            />
          </Suspense>
        ) : (
          <UsersList
            users={users}
            hasMore={!!hasMore}
            isLoading={isLoading}
            isLoadingMore={isLoadingMore}
            selectedUserId={selectedUserId}
            onSelectUser={setSelectedUserId}
            onLoadMore={handleLoadMore}
            filters={filters}
            onFiltersChange={setFilters}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={clearFilters}
            total={usersData?.pages[0]?.total ?? 0}
            segments={segments}
            selectedSegmentIds={filters.segmentIds ?? []}
            onSelectSegment={handleSelectSegment}
            onClearSegments={handleClearSegments}
            onNewPerson={canManagePeople ? () => setNewPersonOpen(true) : undefined}
            canManage={canManagePeople}
          />
        )}
      </UsersLayout>

      {/* New user (ad-hoc contact) dialog */}
      {newPersonOpened && (
        <Suspense fallback={null}>
          <NewPersonDialog
            open={newPersonOpen}
            onOpenChange={setNewPersonOpen}
            onViewPerson={(principalId) => setSelectedUserId(principalId)}
          />
        </Suspense>
      )}

      {segmentFormOpened && (
        <Suspense fallback={null}>
          {/* Create dialog */}
          <SegmentFormDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            onSubmit={handleCreateSegment}
            isPending={createSegment.isPending}
            customAttributes={customAttributes}
            companyAttributes={companyAttributes}
          />

          {/* Edit dialog */}
          <SegmentFormDialog
            open={!!editTarget}
            onOpenChange={(open) => !open && setEditTarget(null)}
            initialValues={
              editTarget
                ? {
                    id: editTarget.id as SegmentId,
                    name: editTarget.name,
                    slug: editTarget.slug,
                    description: editTarget.description ?? '',
                    type: editTarget.type as 'manual' | 'dynamic',
                    rules: editTarget.rules
                      ? {
                          match: editTarget.rules.match,
                          conditions: editTarget.rules.conditions.map((c: SegmentCondition) =>
                            deserializeCondition(c, customAttributes, companyAttributes)
                          ) as unknown as RuleCondition[],
                        }
                      : { match: 'all', conditions: [] },
                  }
                : undefined
            }
            onSubmit={handleUpdateSegment}
            isPending={updateSegment.isPending}
            customAttributes={customAttributes}
            companyAttributes={companyAttributes}
          />
        </Suspense>
      )}

      {/* Delete confirm */}
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={intl.formatMessage(
          { id: 'admin.people.container.deleteTitle', defaultMessage: 'Delete "{name}"?' },
          { name: deleteTarget?.name ?? '' }
        )}
        description={intl.formatMessage({
          id: 'admin.people.container.deleteDescription',
          defaultMessage:
            'This will permanently delete the segment and remove all user memberships. This cannot be undone.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.people.container.delete',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={deleteSegment.isPending}
        onConfirm={handleDeleteSegment}
      />
    </>
  )
}
