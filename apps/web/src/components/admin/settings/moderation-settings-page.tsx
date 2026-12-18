import { useState, useTransition } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useRouter } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { settingsQueries } from '@/lib/client/queries/settings'
import { useUpdateModerationDefault } from '@/lib/client/mutations/settings'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/16/solid'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { SettingsCard, AllEmailsLink } from '@/components/admin/settings/settings-card'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import {
  requireApprovalToToggles,
  togglesToRequireApproval,
  type ApprovalToggles,
} from '@/lib/shared/moderation-policy'

type ModerationInput = Parameters<ReturnType<typeof useUpdateModerationDefault>['mutateAsync']>[0]

export function ModerationPage() {
  const intl = useIntl()
  const router = useRouter()
  const updateModerationDefault = useUpdateModerationDefault()
  const portalConfigQuery = useSuspenseQuery(settingsQueries.portalPageConfig())
  const [isPending, startTransition] = useTransition()

  // Moderation toggles
  const [moderationToggles, setModerationToggles] = useState<ApprovalToggles>(() =>
    requireApprovalToToggles(portalConfigQuery.data.moderationDefault?.requireApproval ?? 'none')
  )
  const [holdImages, setHoldImages] = useState(
    portalConfigQuery.data.moderationDefault?.holdImages === true
  )
  const [holdLinks, setHoldLinks] = useState(
    portalConfigQuery.data.moderationDefault?.holdLinks === true
  )
  // On unless the workspace turned it off.
  const [emailDecisions, setEmailDecisions] = useState(
    portalConfigQuery.data.moderationDefault?.emailDecisions !== false
  )

  // Each switch saves on change. Switches are locked while a save is in
  // flight, so a failed save reverts exactly the change it carried and a
  // later save never includes an unconfirmed one. A failed save reverts the
  // switch; the autosave handler shows the one toast.
  const [saving, setSaving] = useState(false)

  async function save(apply: (checked: boolean) => void, checked: boolean, input: ModerationInput) {
    setSaving(true)
    apply(checked)
    try {
      await updateModerationDefault.mutateAsync(input)
      startTransition(() => router.invalidate())
    } catch {
      apply(!checked)
    } finally {
      setSaving(false)
    }
  }

  function updateModeration(key: keyof ApprovalToggles, checked: boolean) {
    const next = { ...moderationToggles, [key]: checked }
    return save((value) => setModerationToggles((cur) => ({ ...cur, [key]: value })), checked, {
      requireApproval: togglesToRequireApproval(next),
    })
  }

  function updateContentHold(key: 'holdImages' | 'holdLinks', checked: boolean) {
    return save(key === 'holdImages' ? setHoldImages : setHoldLinks, checked, {
      requireApproval: togglesToRequireApproval(moderationToggles),
      [key]: checked,
    })
  }

  function updateEmailDecisions(checked: boolean) {
    return save(setEmailDecisions, checked, {
      requireApproval: togglesToRequireApproval(moderationToggles),
      emailDecisions: checked,
    })
  }

  const disabled = isPending || saving

  return (
    <SettingsPage
      page="/admin/settings/moderation"
      actions={
        <Button asChild variant="outline" size="sm">
          <Link to="/admin/feedback/moderation">
            <ArrowTopRightOnSquareIcon className="size-4" />
            <FormattedMessage
              id="admin.settings.moderation.page.openQueue"
              defaultMessage="Open queue"
            />
          </Link>
        </Button>
      }
    >
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.moderation.page.approvalTitle',
          defaultMessage: 'Approval',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.moderation.page.approvalDescription',
          defaultMessage: 'Posts from these groups wait for review before they publish.',
        })}
      >
        <SettingRows>
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.moderation.page.anonymous',
              defaultMessage: 'Anonymous posts',
            })}
            htmlFor="moderate-anonymous"
            disabled={disabled}
            control={
              <Switch
                id="moderate-anonymous"
                checked={moderationToggles.anonymous}
                onCheckedChange={(checked) => updateModeration('anonymous', checked)}
                disabled={disabled}
              />
            }
          />
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.moderation.page.signedIn',
              defaultMessage: 'Signed-in posts',
            })}
            htmlFor="moderate-authenticated"
            disabled={disabled}
            control={
              <Switch
                id="moderate-authenticated"
                checked={moderationToggles.authenticated}
                onCheckedChange={(checked) => updateModeration('authenticated', checked)}
                disabled={disabled}
              />
            }
          />
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.moderation.page.emailDecision',
              defaultMessage: 'Email authors the decision',
            })}
            htmlFor="moderation-email-decisions"
            disabled={disabled}
            control={
              <>
                <AllEmailsLink group="feedback" />
                <Switch
                  id="moderation-email-decisions"
                  checked={emailDecisions}
                  onCheckedChange={updateEmailDecisions}
                  disabled={disabled}
                />
              </>
            }
          />
        </SettingRows>
      </SettingsCard>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.moderation.page.contentTitle',
          defaultMessage: 'Content review',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.moderation.page.contentDescription',
          defaultMessage: 'Hold posts and comments for review when they contain:',
        })}
      >
        <SettingRows>
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.moderation.page.images',
              defaultMessage: 'Images',
            })}
            htmlFor="moderate-images"
            disabled={disabled}
            control={
              <Switch
                id="moderate-images"
                checked={holdImages}
                onCheckedChange={(checked) => updateContentHold('holdImages', checked)}
                disabled={disabled}
              />
            }
          />
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.moderation.page.links',
              defaultMessage: 'Links',
            })}
            htmlFor="moderate-links"
            disabled={disabled}
            control={
              <Switch
                id="moderate-links"
                checked={holdLinks}
                onCheckedChange={(checked) => updateContentHold('holdLinks', checked)}
                disabled={disabled}
              />
            }
          />
        </SettingRows>
      </SettingsCard>
    </SettingsPage>
  )
}
