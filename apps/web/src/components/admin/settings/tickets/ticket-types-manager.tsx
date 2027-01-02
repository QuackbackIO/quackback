/**
 * The ticket-types registry manager (convergence Phase 4,
 * scratchpad/convergence-design.md): the workspace's user-defined ticket
 * kinds. A type is a label + icon + color + typed field set WITHIN one of the
 * three fixed categories; the category drives behavior (cascade rules, portal
 * visibility, SLA), the type defines the fields a ticket captures.
 *
 * List + create/edit dialog (identity + the DnD field editor per type, which
 * lives in ./fields-editor.tsx) + archive/restore. Archive-not-delete: in-use
 * types stay on ticket history forever. Permission `ticket.manage_types` is
 * enforced by the route and re-checked by every server fn.
 */
import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useSuspenseQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { TicketIcon } from '@heroicons/react/24/outline'
import { Badge } from '@/components/ui/badge'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowIcon, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { TICKET_TYPES } from '@/lib/shared/db-types'
import type { TicketTypeDTO } from '@/lib/shared/tickets'
import { ticketTypeLabel } from '@/components/admin/inbox/ticket-chips'
import { archiveTicketTypeFn, restoreTicketTypeFn } from '@/lib/server/functions/ticket-types'
import { ticketKeys } from '@/lib/client/queries/inbox'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { workflowKeys } from '@/lib/client/queries/workflows'
import { ticketTypesQuery } from './queries'
import { TypeEditorDialog } from './ticket-type-editor-dialog'
import { TYPE_CATEGORY_NOTES } from './ticket-words'
import { toastError } from '@/lib/client/error-notice'

export function TicketTypesManager({
  creating,
  onCreatingChange,
}: {
  /** The page header's "New type" button opens the editor for a fresh type. */
  creating: boolean
  onCreatingChange: (creating: boolean) => void
}) {
  const intl = useIntl()
  const qc = useQueryClient()
  const { data: types } = useSuspenseQuery(ticketTypesQuery)

  const [editing, setEditing] = useState<TicketTypeDTO | null>(null)
  const dialogOpen = creating || editing !== null
  const [toArchive, setToArchive] = useState<TicketTypeDTO | null>(null)

  const live = types.filter((t) => !t.archived)
  const archived = types.filter((t) => t.archived)

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ticketKeys.types() }),
      qc.invalidateQueries({ queryKey: ticketTypesQuery.queryKey }),
      // Archiving or restoring a field changes the views and workflows that use it.
      qc.invalidateQueries({ queryKey: workflowKeys.all() }),
      qc.invalidateQueries({ queryKey: conversationKeys.agentViews() }),
    ])
  }

  async function handleArchive() {
    if (!toArchive) return
    try {
      await archiveTicketTypeFn({ data: { id: toArchive.id } })
      toast.success(
        intl.formatMessage(
          { id: 'admin.settings.tickets.types.archived', defaultMessage: 'Archived "{name}"' },
          { name: toArchive.name }
        )
      )
      await refresh()
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.tickets.types.archiveFailed',
          defaultMessage: 'Failed to archive type',
        })
      )
    } finally {
      setToArchive(null)
    }
  }

  async function handleRestore(type: TicketTypeDTO) {
    try {
      await restoreTicketTypeFn({ data: { id: type.id } })
      toast.success(
        intl.formatMessage(
          { id: 'admin.settings.tickets.types.restored', defaultMessage: 'Restored "{name}"' },
          { name: type.name }
        )
      )
      await refresh()
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.tickets.types.restoreFailed',
          defaultMessage: 'Failed to restore type',
        })
      )
    }
  }

  return (
    <SettingsCard flush>
      <div className="divide-y divide-border/40">
        {TICKET_TYPES.map((category) => {
          const group = live.filter((t) => t.category === category)
          if (group.length === 0) return null
          return (
            <div key={category}>
              <div className="px-4 sm:px-6 pt-4 pb-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  {ticketTypeLabel(category, intl)}
                  <span className="font-normal">
                    {' · '}
                    {intl.formatMessage(TYPE_CATEGORY_NOTES[category])}
                  </span>
                </p>
              </div>
              <SettingsList>
                {group.map((type) => (
                  <TypeRow
                    key={type.id}
                    type={type}
                    onEdit={() => setEditing(type)}
                    onArchive={() => setToArchive(type)}
                  />
                ))}
              </SettingsList>
            </div>
          )
        })}

        {archived.length > 0 && (
          <div>
            <div className="px-4 sm:px-6 pt-4 pb-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.tickets.types.archivedGroup"
                  defaultMessage="Archived"
                />
                <span className="font-normal">
                  {' · '}
                  <FormattedMessage
                    id="admin.settings.tickets.types.archivedNote"
                    defaultMessage="kept on ticket history, hidden from pickers."
                  />
                </span>
              </p>
            </div>
            <SettingsList>
              {archived.map((type) => (
                <TypeRow key={type.id} type={type} onRestore={() => handleRestore(type)} />
              ))}
            </SettingsList>
          </div>
        )}
      </div>

      <TypeEditorDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null)
            onCreatingChange(false)
          }
        }}
        type={editing}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={!!toArchive}
        onOpenChange={() => setToArchive(null)}
        title={intl.formatMessage({
          id: 'admin.settings.tickets.types.archiveTitle',
          defaultMessage: 'Archive type?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.tickets.types.archiveDescription',
            defaultMessage:
              'Archive "{name}"? It stays on existing tickets but leaves every picker. You can restore it later.',
          },
          { name: toArchive?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.tickets.types.archiveConfirm',
          defaultMessage: 'Archive type',
        })}
        onConfirm={handleArchive}
      />
    </SettingsCard>
  )
}

interface TypeRowProps {
  type: TicketTypeDTO
  onEdit?: () => void
  onArchive?: () => void
  onRestore?: () => void
}

function TypeRow({ type, onEdit, onArchive, onRestore }: TypeRowProps) {
  const intl = useIntl()
  const names = type.fields.slice(0, 5).map((f) => f.label)
  const fieldSummary =
    type.fields.length === 0
      ? intl.formatMessage({
          id: 'admin.settings.tickets.types.noFields',
          defaultMessage: 'No custom fields',
        })
      : intl.formatMessage(
          {
            id: 'admin.settings.tickets.types.fieldCount',
            defaultMessage: '{count, plural, one {# field} other {# fields}} · {names}',
          },
          {
            count: type.fields.length,
            names: `${intl.formatList(names, { type: 'unit', style: 'short' })}${
              type.fields.length > 5 ? ', …' : ''
            }`,
          }
        )
  const ticketCount =
    type.ticketCount !== undefined && type.ticketCount > 0
      ? intl.formatMessage(
          {
            id: 'admin.settings.tickets.types.ticketCount',
            defaultMessage: '{count, plural, one {# ticket} other {# tickets}}',
          },
          { count: type.ticketCount }
        )
      : null
  const actions = onRestore
    ? [
        {
          label: intl.formatMessage({
            id: 'admin.settings.tickets.types.restore',
            defaultMessage: 'Restore',
          }),
          onSelect: onRestore,
        },
      ]
    : [
        ...(onEdit
          ? [
              {
                label: intl.formatMessage({
                  id: 'admin.settings.tickets.types.edit',
                  defaultMessage: 'Edit',
                }),
                onSelect: onEdit,
              },
            ]
          : []),
        ...(onArchive
          ? [
              {
                label: intl.formatMessage({
                  id: 'admin.settings.tickets.types.archive',
                  defaultMessage: 'Archive',
                }),
                onSelect: onArchive,
              },
            ]
          : []),
      ]
  return (
    <SettingsListRow
      leading={
        type.icon ? (
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-sm"
            style={{ backgroundColor: `${type.color}1f` }}
            aria-hidden
          >
            {type.icon}
          </span>
        ) : (
          <RowIcon icon={TicketIcon} />
        )
      }
      title={<span dir="auto">{type.name}</span>}
      actionsLabel={type.name}
      meta={
        <span dir="auto">
          {fieldSummary}
          {ticketCount ? ` · ${ticketCount}` : null}
        </span>
      }
      badges={
        <>
          {type.category !== 'customer' && (
            <Badge variant="subtle">
              <FormattedMessage
                id="admin.settings.tickets.types.internal"
                defaultMessage="Internal"
              />
            </Badge>
          )}
          {type.archived && (
            <Badge variant="subtle">
              <FormattedMessage
                id="admin.settings.tickets.types.archivedBadge"
                defaultMessage="Archived"
              />
            </Badge>
          )}
        </>
      }
      actions={actions}
    />
  )
}
