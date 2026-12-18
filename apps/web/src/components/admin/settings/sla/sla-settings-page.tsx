import { useMemo, useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ShieldCheckIcon } from '@heroicons/react/24/outline'
import { settingsQueries } from '@/lib/client/queries/settings'
import { useUpdateDefaultSlaPolicy } from '@/lib/client/mutations/settings'
import {
  archiveSlaPolicyFn,
  restoreSlaPolicyFn,
  type SlaPolicyDTO,
} from '@/lib/server/functions/sla'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SlaRulesPopover } from '@/components/admin/settings/sla-rules-popover'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PolicyEditorDialog, type EditorState } from './sla-policy-editor'
import { slaOfficeHoursQuery, slaPoliciesQuery } from './sla-queries'
import { targetsSummary } from './sla-words'

/** A workflow's state, in the tooltip naming the workflows that use a policy. */
const WORKFLOW_STATUS = defineMessages({
  live: { id: 'admin.settings.sla.row.statusLive', defaultMessage: 'live' },
  paused: { id: 'admin.settings.sla.row.statusPaused', defaultMessage: 'paused' },
  draft: { id: 'admin.settings.sla.row.statusDraft', defaultMessage: 'draft' },
})

const DEFAULT_SLA_NONE = '__none__'

export function SlaSettingsPage() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const { data: policies } = useSuspenseQuery(slaPoliciesQuery)
  const { data: officeHours } = useQuery(slaOfficeHoursQuery)
  const { data: defaultSla } = useQuery(settingsQueries.defaultSlaPolicy())
  const updateDefaultSla = useUpdateDefaultSlaPolicy()
  const officeHoursEnabled = officeHours?.officeHoursEnabled ?? false
  const [tab, setTab] = useState<'live' | 'archived'>('live')
  const [editor, setEditor] = useState<EditorState>(null)

  const live = useMemo(() => policies.filter((p) => !p.archivedAt), [policies])
  const archived = useMemo(() => policies.filter((p) => p.archivedAt), [policies])
  const rows = tab === 'live' ? live : archived

  const refresh = () => void queryClient.invalidateQueries({ queryKey: slaPoliciesQuery.queryKey })

  const archiveMutation = useMutation({
    mutationFn: (id: string) => archiveSlaPolicyFn({ data: { id } }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(
          intl.formatMessage(
            {
              id: 'admin.settings.sla.page.inUse',
              defaultMessage:
                '{count, plural, one {In use by a live workflow: {names}. Pause or edit it first.} other {In use by live workflows: {names}. Pause or edit them first.}}',
            },
            {
              count: result.workflows.length,
              names: intl.formatList(result.workflows.map((w) => w.name)),
            }
          )
        )
        return
      }
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.sla.page.archived',
          defaultMessage: 'Policy archived',
        })
      )
      refresh()
    },
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.sla.page.archiveFailed',
          defaultMessage: 'Failed to archive policy',
        })
      ),
  })

  const restoreMutation = useMutation({
    mutationFn: (id: string) => restoreSlaPolicyFn({ data: { id } }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.sla.page.restored',
          defaultMessage: 'Policy restored',
        })
      )
      refresh()
    },
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.sla.page.restoreFailed',
          defaultMessage: 'Failed to restore policy',
        })
      ),
  })

  return (
    <SettingsPage
      page="/admin/settings/sla"
      description={intl.formatMessage({
        id: 'admin.settings.sla.page.description',
        defaultMessage: 'Response and resolution targets.',
      })}
    >
      <SettingsCard>
        <SettingRows>
          <SettingRow
            label={intl.formatMessage({
              id: 'settings.sla.defaultPolicy',
              defaultMessage: 'Default policy',
            })}
            description={intl.formatMessage({
              id: 'settings.sla.defaultPolicyHint',
              defaultMessage: 'Applied when a conversation starts',
            })}
            control={
              <>
                <SlaRulesPopover />
                <Select
                  value={defaultSla?.policyId ?? DEFAULT_SLA_NONE}
                  onValueChange={(value) =>
                    updateDefaultSla.mutate({ policyId: value === DEFAULT_SLA_NONE ? null : value })
                  }
                  disabled={updateDefaultSla.isPending}
                >
                  <SelectTrigger size="sm" className="w-[200px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_SLA_NONE}>
                      {intl.formatMessage({
                        id: 'settings.sla.defaultPolicyNone',
                        defaultMessage: 'None',
                      })}
                    </SelectItem>
                    {live.map((policy) => (
                      <SelectItem key={policy.id} value={policy.id}>
                        <span dir="auto">{policy.name}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            }
          />
        </SettingRows>
      </SettingsCard>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.sla.page.policies',
          defaultMessage: 'Policies',
        })}
        action={
          <NewButton noun="policy" onClick={() => setEditor({ mode: 'create', seed: null })}>
            <FormattedMessage id="admin.settings.sla.page.newPolicy" defaultMessage="New policy" />
          </NewButton>
        }
        flush
      >
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as 'live' | 'archived')}
          variant="line"
          className="gap-0 px-4 sm:px-6"
        >
          <TabsList className="h-9">
            <TabsTrigger value="live" className="pb-2">
              {intl.formatMessage(
                {
                  id: 'admin.settings.sla.page.liveTab',
                  defaultMessage: '{count, plural, =0 {Live} other {Live (#)}}',
                },
                { count: live.length }
              )}
            </TabsTrigger>
            <TabsTrigger value="archived" className="pb-2">
              {intl.formatMessage(
                {
                  id: 'admin.settings.sla.page.archivedTab',
                  defaultMessage: '{count, plural, =0 {Archived} other {Archived (#)}}',
                },
                { count: archived.length }
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {rows.length === 0 ? (
          <EmptyState
            size="compact"
            icon={ShieldCheckIcon}
            title={
              tab === 'live'
                ? intl.formatMessage({
                    id: 'admin.settings.sla.page.empty',
                    defaultMessage: 'No SLA policies yet',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.sla.page.emptyArchived',
                    defaultMessage: 'No archived policies',
                  })
            }
            description={
              tab === 'live'
                ? intl.formatMessage({
                    id: 'admin.settings.sla.page.emptyDescription',
                    defaultMessage: 'Create one, then apply it from a workflow.',
                  })
                : undefined
            }
          />
        ) : (
          <SettingsList>
            {rows.map((p) => (
              <PolicyRow
                key={p.id}
                policy={p}
                officeHoursEnabled={officeHoursEnabled}
                onEdit={() => setEditor({ mode: 'edit', policy: p })}
                onClone={() => setEditor({ mode: 'create', seed: p })}
                onArchive={() => archiveMutation.mutate(p.id)}
                onRestore={() => restoreMutation.mutate(p.id)}
              />
            ))}
          </SettingsList>
        )}
      </SettingsCard>

      {editor && (
        <PolicyEditorDialog
          key={editor.mode === 'edit' ? editor.policy.id : (editor.seed?.id ?? 'new')}
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null)
            refresh()
          }}
        />
      )}
    </SettingsPage>
  )
}

function PolicyRow({
  policy,
  officeHoursEnabled,
  onEdit,
  onClone,
  onArchive,
  onRestore,
}: {
  policy: SlaPolicyDTO
  officeHoursEnabled: boolean
  onEdit: () => void
  onClone: () => void
  onArchive: () => void
  onRestore: () => void
}) {
  const intl = useIntl()
  const isArchived = !!policy.archivedAt
  const usedBy = policy.usedByWorkflows
  const details = [
    targetsSummary(intl, policy),
    policy.pauseOnSnooze
      ? intl.formatMessage({
          id: 'admin.settings.sla.row.pausesOnSnooze',
          defaultMessage: 'Pauses on snooze',
        })
      : null,
    // Only shown when the ticket clock exists; the flag is inert otherwise.
    policy.pauseOnPending && policy.timeToResolveTargetSecs
      ? intl.formatMessage({
          id: 'admin.settings.sla.row.pausesWhilePending',
          defaultMessage: 'Pauses while pending',
        })
      : null,
  ].filter(Boolean)
  const statusWord = (status: string) =>
    status in WORKFLOW_STATUS
      ? intl.formatMessage(WORKFLOW_STATUS[status as keyof typeof WORKFLOW_STATUS])
      : status
  return (
    <SettingsListRow
      title={<span dir="auto">{policy.name}</span>}
      actionsLabel={policy.name}
      meta={details.join(' · ')}
      badges={
        officeHoursEnabled && (
          <Badge variant="secondary">
            <FormattedMessage
              id="admin.settings.sla.row.officeHours"
              defaultMessage="Office hours"
            />
          </Badge>
        )
      }
      trailing={
        usedBy.length > 0 && (
          <span
            className="cursor-default underline decoration-dotted underline-offset-2"
            title={usedBy.map((w) => `${w.name} (${statusWord(w.status)})`).join('\n')}
          >
            <FormattedMessage
              id="admin.settings.sla.row.usedBy"
              defaultMessage="{count, plural, one {Used by # workflow} other {Used by # workflows}}"
              values={{ count: usedBy.length }}
            />
          </span>
        )
      }
      actions={
        isArchived
          ? [
              {
                label: intl.formatMessage({
                  id: 'admin.settings.sla.row.restore',
                  defaultMessage: 'Restore',
                }),
                onSelect: onRestore,
              },
            ]
          : [
              {
                label: intl.formatMessage({
                  id: 'admin.settings.sla.row.edit',
                  defaultMessage: 'Edit',
                }),
                onSelect: onEdit,
              },
              {
                label: intl.formatMessage({
                  id: 'admin.settings.sla.row.clone',
                  defaultMessage: 'Clone',
                }),
                onSelect: onClone,
              },
              {
                label: intl.formatMessage({
                  id: 'admin.settings.sla.row.archive',
                  defaultMessage: 'Archive',
                }),
                onSelect: onArchive,
              },
            ]
      }
    />
  )
}
