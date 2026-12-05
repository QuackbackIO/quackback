/**
 * The Language card's switch for translating feedback posts for visitors.
 * Without an AI model for it the switch is off and disabled and the row says
 * what to set; once on, it says how many posts were translated this month.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { AUTOSAVE } from '@/lib/client/autosave'
import {
  getPostTranslationStatusFn,
  updateLanguageSettingsFn,
} from '@/lib/server/functions/language-settings'
import type { LanguageConfig } from '@/lib/shared/types/settings'

const statusKey = ['settings', 'language', 'post-translation-status'] as const

export function PostTranslationRow({
  on,
  onSaved,
}: {
  on: boolean
  onSaved: (next: LanguageConfig) => void
}): React.ReactElement {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const status = useQuery({ queryKey: statusKey, queryFn: () => getPostTranslationStatusFn() })
  const save = useMutation({
    meta: AUTOSAVE,
    mutationFn: (translatePosts: boolean) => updateLanguageSettingsFn({ data: { translatePosts } }),
    onSuccess: (next) => {
      onSaved(next)
      // Pages learn whether to translate from the root context.
      void router.invalidate()
      void queryClient.invalidateQueries({ queryKey: statusKey })
    },
  })
  const aiAvailable = status.data?.aiAvailable ?? false
  const checked = save.isPending ? !!save.variables : on

  return (
    <SettingRow
      label={intl.formatMessage({
        id: 'admin.settings.language.translatePosts.label',
        defaultMessage: 'Translate feedback posts',
      })}
      description={
        <>
          <FormattedMessage
            id="admin.settings.language.translatePosts.description"
            defaultMessage="Visitors read posts in their own language. AI translates a post the first time someone reads it in another language."
          />
          {status.data && !aiAvailable && (
            <span className="mt-1 block" data-testid="post-translation-needs-ai">
              <FormattedMessage
                id="admin.settings.language.translatePosts.needsAi"
                defaultMessage="Needs an AI model. Set AI_POST_TRANSLATION_MODEL or AI_CHAT_MODEL."
              />
            </span>
          )}
          {status.data && aiAvailable && on && (
            <span className="mt-1 block" data-testid="post-translation-usage">
              <FormattedMessage
                id="admin.settings.language.translatePosts.usage"
                defaultMessage="{count, plural, one {# post translated this month} other {# posts translated this month}}"
                values={{ count: status.data.translatedThisMonth }}
              />
            </span>
          )}
        </>
      }
      htmlFor="translate-posts"
      control={
        <Switch
          id="translate-posts"
          checked={checked && (aiAvailable || on)}
          onCheckedChange={(next) => save.mutate(next)}
          disabled={!status.data || (!aiAvailable && !on) || save.isPending}
        />
      }
    />
  )
}
