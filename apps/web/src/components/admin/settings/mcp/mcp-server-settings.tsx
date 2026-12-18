import { useState, useTransition } from 'react'
import { useIntl } from 'react-intl'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { UpgradeModal } from '@/components/admin/upgrade'
import { updateDeveloperConfigFn } from '@/lib/server/functions/settings'
import { settingsQueries } from '@/lib/client/queries/settings'
import { isPlanRefusal } from '@/lib/shared/describe-upgrade'

interface McpServerSettingsProps {
  entitled: boolean
  initialEnabled: boolean
  initialDynamicRegistrationEnabled: boolean
}

function BusySwitch({
  id,
  label,
  checked,
  disabled,
  busy,
  onCheckedChange,
}: {
  id: string
  label: string
  checked: boolean
  disabled: boolean
  busy: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <>
      {busy && <ArrowPathIcon className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={label}
      />
    </>
  )
}

export function McpServerSettings({
  entitled,
  initialEnabled,
  initialDynamicRegistrationEnabled,
}: McpServerSettingsProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [enabled, setEnabled] = useState(initialEnabled)
  const [dynamicRegistration, setDynamicRegistration] = useState(initialDynamicRegistrationEnabled)

  const save = async (data: {
    mcpEnabled?: boolean
    oauthDynamicClientRegistrationEnabled?: boolean
  }) => {
    setSaving(true)
    try {
      await updateDeveloperConfigFn({ data })
      // The page seeds these switches from the cached developer config when
      // the tab mounts again, so the save has to mark it stale.
      await queryClient.invalidateQueries({ queryKey: settingsQueries.developerConfig().queryKey })
      startTransition(() => {
        router.invalidate()
      })
    } catch (error) {
      if (data.mcpEnabled === true && isPlanRefusal(error)) {
        setEnabled(false)
        setUpgradeOpen(true)
        return
      }
      throw error
    } finally {
      setSaving(false)
    }
  }

  const isBusy = saving || isPending

  return (
    <>
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.developers.mcp.server',
            defaultMessage: 'MCP server',
          })}
          htmlFor="mcp-toggle"
          description={intl.formatMessage({
            id: 'admin.settings.developers.mcp.serverDescription',
            defaultMessage: 'Let AI coding tools work with your feedback over MCP.',
          })}
          control={
            <BusySwitch
              id="mcp-toggle"
              label={intl.formatMessage({
                id: 'admin.settings.developers.mcp.server',
                defaultMessage: 'MCP server',
              })}
              checked={enabled}
              disabled={isBusy}
              busy={isBusy}
              onCheckedChange={(c) => {
                if (c && !entitled) {
                  setUpgradeOpen(true)
                  return
                }
                setEnabled(c)
                void save({ mcpEnabled: c })
              }}
            />
          }
        />
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.developers.mcp.dynamicRegistration',
            defaultMessage: 'Dynamic client registration',
          })}
          htmlFor="dynamic-registration-toggle"
          description={intl.formatMessage({
            id: 'admin.settings.developers.mcp.dynamicRegistrationDescription',
            defaultMessage:
              'Let new OAuth apps register themselves. Already-connected apps keep working when this is off.',
          })}
          control={
            <BusySwitch
              id="dynamic-registration-toggle"
              label={intl.formatMessage({
                id: 'admin.settings.developers.mcp.dynamicRegistration',
                defaultMessage: 'Dynamic client registration',
              })}
              checked={dynamicRegistration}
              disabled={isBusy}
              busy={isBusy}
              onCheckedChange={(c) => {
                setDynamicRegistration(c)
                void save({ oauthDynamicClientRegistrationEnabled: c })
              }}
            />
          }
        />
      </SettingRows>
      <UpgradeModal open={upgradeOpen} onOpenChange={setUpgradeOpen} entitlement="mcpServer" />
    </>
  )
}
