'use client'

import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { TimeAgo } from '@/components/ui/time-ago'
import { BoltIcon } from '@heroicons/react/24/outline'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { StateBadge, type BadgeState } from '@/components/shared/state-badge'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowIcon, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { UpgradeModal } from '@/components/admin/upgrade'
import { CreateWebhookDialog } from './create-webhook-dialog'
import { EditWebhookDialog } from './edit-webhook-dialog'
import { DeleteWebhookDialog } from './delete-webhook-dialog'
import { webhookEventShortLabel } from './webhook-event-words'
import type { Webhook } from '@/lib/shared/types'

const WEBHOOK_LIMIT = 25

interface WebhooksSettingsProps {
  webhooks: Webhook[]
  entitled: boolean
}

export function WebhooksSettings({ webhooks, entitled }: WebhooksSettingsProps) {
  const intl = useIntl()
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [editWebhook, setEditWebhook] = useState<Webhook | null>(null)
  const [deleteWebhook, setDeleteWebhook] = useState<Webhook | null>(null)

  const requestCreate = () => {
    if (!entitled) {
      setUpgradeOpen(true)
      return
    }
    setCreateDialogOpen(true)
  }

  /** The default (active, no failures) state shows no badge. */
  const getState = (webhook: Webhook): BadgeState | null => {
    if (webhook.status === 'disabled') return webhook.failureCount >= 50 ? 'error' : 'off'
    if (webhook.failureCount >= 25) return 'error'
    if (webhook.failureCount > 0) return 'attention'
    return null
  }

  /** Visible failure context, so it never hides in a tooltip. */
  const getFailureNote = (webhook: Webhook) => {
    if (webhook.status === 'disabled' && webhook.failureCount >= 50) {
      return intl.formatMessage(
        {
          id: 'admin.settings.developers.webhooks.autoDisabled',
          defaultMessage: 'Auto-disabled after {count} failures',
        },
        { count: webhook.failureCount }
      )
    }
    if (webhook.failureCount > 0) {
      return intl.formatMessage(
        {
          id: 'admin.settings.developers.webhooks.consecutiveFailures',
          defaultMessage:
            '{count, plural, one {# consecutive failure} other {# consecutive failures}}',
        },
        { count: webhook.failureCount }
      )
    }
    return null
  }

  const atLimit = webhooks.length >= WEBHOOK_LIMIT
  const newWebhookButton = (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      {atLimit && (
        <span className="text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.developers.webhooks.limitReached"
            defaultMessage="Limit of {limit} webhooks reached"
            values={{ limit: WEBHOOK_LIMIT }}
          />
        </span>
      )}
      <NewButton noun="webhook" onClick={requestCreate} disabled={atLimit}>
        <FormattedMessage
          id="admin.settings.developers.webhooks.newWebhook"
          defaultMessage="New webhook"
        />
      </NewButton>
    </div>
  )

  return (
    <>
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.developers.webhooks.title',
          defaultMessage: 'Webhooks',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.developers.webhooks.description',
          defaultMessage: 'Receive an HTTP POST when events happen in your workspace.',
        })}
        action={newWebhookButton}
        flush
      >
        {webhooks.length === 0 ? (
          <EmptyState
            size="compact"
            icon={BoltIcon}
            title={intl.formatMessage({
              id: 'admin.settings.developers.webhooks.emptyTitle',
              defaultMessage: 'No webhooks yet',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.developers.webhooks.emptyDescription',
              defaultMessage:
                'Get notified when posts are created, statuses change or comments arrive.',
            })}
          />
        ) : (
          <SettingsList>
            {webhooks.map((webhook) => (
              <SettingsListRow
                key={webhook.id}
                leading={<RowIcon icon={BoltIcon} />}
                title={webhook.url}
                badges={getState(webhook) && <StateBadge state={getState(webhook)!} />}
                meta={
                  <>
                    {getFailureNote(webhook) && (
                      <span className="text-destructive">{getFailureNote(webhook)}</span>
                    )}
                    {getFailureNote(webhook) && ' · '}
                    {webhook.lastError && webhook.failureCount > 0 ? (
                      <span className="text-destructive" title={webhook.lastError}>
                        <FormattedMessage
                          id="admin.settings.developers.webhooks.lastError"
                          defaultMessage="Error: {error}"
                          values={{ error: <span dir="auto">{webhook.lastError}</span> }}
                        />
                      </span>
                    ) : (
                      <>
                        {intl.formatList(
                          webhook.events.map((e) => webhookEventShortLabel(intl, e)),
                          { type: 'unit' }
                        )}
                        {webhook.lastTriggeredAt && (
                          <>
                            {' · '}
                            <FormattedMessage
                              id="admin.settings.developers.webhooks.lastFired"
                              defaultMessage="Last fired {time}"
                              values={{ time: <TimeAgo date={webhook.lastTriggeredAt} /> }}
                            />
                          </>
                        )}
                      </>
                    )}
                  </>
                }
                actions={[
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.developers.webhooks.edit',
                      defaultMessage: 'Edit',
                    }),
                    onSelect: () => setEditWebhook(webhook),
                  },
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.developers.webhooks.delete',
                      defaultMessage: 'Delete',
                    }),
                    destructive: true,
                    onSelect: () => setDeleteWebhook(webhook),
                  },
                ]}
              />
            ))}
          </SettingsList>
        )}
      </SettingsCard>

      {/* Dialogs */}
      <CreateWebhookDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onPlanRefusal={() => {
          setCreateDialogOpen(false)
          setUpgradeOpen(true)
        }}
      />
      <UpgradeModal open={upgradeOpen} onOpenChange={setUpgradeOpen} entitlement="webhooks" />

      {editWebhook && (
        <EditWebhookDialog
          webhook={editWebhook}
          open={!!editWebhook}
          onOpenChange={(open) => !open && setEditWebhook(null)}
        />
      )}

      {deleteWebhook && (
        <DeleteWebhookDialog
          webhook={deleteWebhook}
          open={!!deleteWebhook}
          onOpenChange={(open) => !open && setDeleteWebhook(null)}
        />
      )}
    </>
  )
}
