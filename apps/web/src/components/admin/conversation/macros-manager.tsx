/**
 * Admin manager for macros (support platform §4.6) — the surface that replaces
 * the old "Saved replies" editor on the Conversations settings page. Lists the
 * workspace's macros and opens a dialog to create/edit one: name, scope, a body
 * with a variables helper row, and a builder for the bundled actions.
 *
 * Only the actions a conversation service can actually run are offered here
 * (assign agent, assign team, add tag, set priority, snooze, close, set
 * attribute). set_attribute pairs a definition picker with a typed value
 * input; the apply path validates against the definition and records the
 * invoking agent as the writer.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { DocumentDuplicateIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { macrosQuery } from '@/lib/client/queries/macros'
import { useDeleteMacro } from '@/lib/client/mutations/macros'
import { Badge } from '@/components/ui/badge'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { MacroEditorDialog, type MacroRow } from './macro-editor-dialog'
import { SCOPE_LABELS } from './macro-words'

export function MacrosManager({
  creating,
  onCreatingChange,
}: {
  /** The page header's "New macro" button drives the create dialog. */
  creating: boolean
  onCreatingChange: (creating: boolean) => void
}) {
  const { data } = useQuery(macrosQuery())
  const macros = (data?.macros ?? []) as MacroRow[]
  const [editing, setEditing] = useState<MacroRow | null>(null)
  const [deleting, setDeleting] = useState<MacroRow | null>(null)
  const deleteMacro = useDeleteMacro()
  const intl = useIntl()

  return (
    <>
      {macros.length === 0 ? (
        <EmptyState
          size="compact"
          icon={DocumentDuplicateIcon}
          title={intl.formatMessage({
            id: 'admin.settings.macros.list.empty',
            defaultMessage: 'No macros yet',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.macros.list.emptyDescription',
            defaultMessage: 'Save a reply you send often, with variables and actions.',
          })}
        />
      ) : (
        <SettingsList>
          {macros.map((macro) => (
            <SettingsListRow
              key={macro.id}
              title={<span dir="auto">{macro.name}</span>}
              actionsLabel={macro.name}
              meta={<span dir="auto">{macro.body}</span>}
              badges={
                macro.scope !== 'support' && (
                  <Badge variant="secondary" className="shrink-0 text-[11px]">
                    {intl.formatMessage(SCOPE_LABELS[macro.scope])}
                  </Badge>
                )
              }
              trailing={
                macro.actions.length > 0
                  ? intl.formatMessage(
                      {
                        id: 'admin.settings.macros.list.actionCount',
                        defaultMessage: '{count, plural, one {# action} other {# actions}}',
                      },
                      { count: macro.actions.length }
                    )
                  : undefined
              }
              actions={[
                {
                  label: intl.formatMessage({
                    id: 'admin.settings.macros.list.edit',
                    defaultMessage: 'Edit',
                  }),
                  onSelect: () => setEditing(macro),
                },
                {
                  label: intl.formatMessage({
                    id: 'admin.settings.macros.list.delete',
                    defaultMessage: 'Delete',
                  }),
                  destructive: true,
                  onSelect: () => setDeleting(macro),
                },
              ]}
            />
          ))}
        </SettingsList>
      )}
      {(creating || editing) && (
        <MacroEditorDialog
          macro={editing}
          onClose={() => {
            setEditing(null)
            onCreatingChange(false)
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        variant="destructive"
        title={intl.formatMessage({
          id: 'admin.settings.macros.list.deleteTitle',
          defaultMessage: 'Delete macro?',
        })}
        description={
          deleting
            ? intl.formatMessage(
                {
                  id: 'admin.settings.macros.list.deleteDescription',
                  defaultMessage: '"{name}" will be removed from the composer for everyone.',
                },
                { name: deleting.name }
              )
            : undefined
        }
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.macros.list.deleteConfirm',
          defaultMessage: 'Delete macro',
        })}
        isPending={deleteMacro.isPending}
        onConfirm={() => {
          const target = deleting
          if (!target) return
          deleteMacro.mutate(target.id, {
            onSuccess: () => {
              toast.success(
                intl.formatMessage({
                  id: 'admin.settings.macros.list.deleted',
                  defaultMessage: 'Macro deleted',
                })
              )
              setDeleting(null)
            },
            onError: () =>
              toast.error(
                intl.formatMessage({
                  id: 'admin.settings.macros.list.deleteFailed',
                  defaultMessage: 'Failed to delete macro',
                })
              ),
          })
        }}
      />
    </>
  )
}
