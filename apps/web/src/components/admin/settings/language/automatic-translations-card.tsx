/** What is translated without anyone asking, one switch each. */
import { useState } from 'react'
import { FormattedMessage, defineMessages, useIntl, type MessageDescriptor } from 'react-intl'
import { UpgradeModal } from '@/components/admin/upgrade'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { updateLanguageSettingsFn } from '@/lib/server/functions/language-settings-changes'
import {
  AUTOMATIC_TRANSLATION_KINDS,
  type AutomaticTranslationKind,
  type AutomaticTranslationState,
  type LanguageSettingsView,
} from '@/lib/shared/language-settings-view'
import { useSaveLanguages } from './use-language-settings'

const LABELS: Record<AutomaticTranslationKind, MessageDescriptor> = defineMessages({
  articles: {
    id: 'admin.settings.language.automatic.articles',
    defaultMessage: 'Help center articles',
  },
  changelog: {
    id: 'admin.settings.language.automatic.changelog',
    defaultMessage: 'Changelog entries',
  },
  posts: { id: 'admin.settings.language.automatic.posts', defaultMessage: 'Feedback posts' },
  conversations: {
    id: 'admin.settings.language.automatic.conversations',
    defaultMessage: 'Conversations',
  },
})

const DRAFTS = {
  id: 'admin.settings.language.automatic.drafts',
  defaultMessage: 'Drafts for you to publish.',
}

const DESCRIPTIONS: Record<AutomaticTranslationKind, MessageDescriptor> = {
  articles: DRAFTS,
  changelog: DRAFTS,
  ...defineMessages({
    posts: {
      id: 'admin.settings.language.automatic.postsDescription',
      defaultMessage: 'Translated when someone reads them.',
    },
    conversations: {
      id: 'admin.settings.language.automatic.conversationsDescription',
      defaultMessage: 'Translated both ways.',
    },
  }),
}

/** The setting each switch saves. */
const FIELDS = {
  articles: 'translateArticles',
  changelog: 'translateChangelog',
  posts: 'translatePosts',
  conversations: 'translateConversations',
} as const satisfies Record<AutomaticTranslationKind, string>

export function AutomaticTranslationsCard({ view }: { view: LanguageSettingsView }) {
  const intl = useIntl()
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const oneLanguage = view.languages.length === 0
  const noModel = AUTOMATIC_TRANSLATION_KINDS.every(
    (kind) => view.automatic[kind].blocked === 'no_model'
  )
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.language.automatic.title',
        defaultMessage: 'Automatic translations',
      })}
      description={
        oneLanguage
          ? intl.formatMessage({
              id: 'admin.settings.language.automatic.oneLanguage',
              defaultMessage: 'Add a language to turn these on.',
            })
          : noModel
            ? intl.formatMessage({
                id: 'admin.settings.language.automatic.noModel',
                defaultMessage:
                  'Set AI_CHAT_MODEL to turn on automatic translations. You can still write each language yourself.',
              })
            : undefined
      }
    >
      <SettingRows>
        {AUTOMATIC_TRANSLATION_KINDS.map((kind) => (
          <AutomaticRow
            key={kind}
            kind={kind}
            state={view.automatic[kind]}
            oneLanguage={oneLanguage}
            showReason={!noModel && !oneLanguage}
            translatedThisMonth={kind === 'posts' ? view.postsTranslatedThisMonth : 0}
            onNeedsUpgrade={() => setUpgradeOpen(true)}
          />
        ))}
      </SettingRows>
      <UpgradeModal
        open={upgradeOpen}
        onOpenChange={setUpgradeOpen}
        entitlement="aiArticleTranslation"
      />
    </SettingsCard>
  )
}

/** A switch that cannot run can be turned off, and not on. */
function AutomaticRow({
  kind,
  state,
  oneLanguage,
  showReason,
  translatedThisMonth,
  onNeedsUpgrade,
}: {
  kind: AutomaticTranslationKind
  state: AutomaticTranslationState
  oneLanguage: boolean
  showReason: boolean
  translatedThisMonth: number
  onNeedsUpgrade: () => void
}) {
  const intl = useIntl()
  const save = useSaveLanguages((on: boolean) =>
    updateLanguageSettingsFn({ data: { [FIELDS[kind]]: on } })
  )
  const on = save.isPending ? save.variables : state.on
  const id = `translate-${kind}`
  const greyed = !on && (oneLanguage || state.blocked === 'no_model')
  return (
    <SettingRow
      label={intl.formatMessage(LABELS[kind])}
      htmlFor={id}
      disabled={greyed}
      description={
        state.blocked === 'no_model' && showReason ? (
          <FormattedMessage
            id="admin.settings.language.automatic.needsModel"
            defaultMessage="Needs an AI model."
          />
        ) : (
          <>
            {intl.formatMessage(DESCRIPTIONS[kind])}
            {on && !state.blocked && translatedThisMonth > 0 && (
              <>
                {' '}
                <FormattedMessage
                  id="admin.settings.language.translatePosts.usage"
                  defaultMessage="{count, plural, one {# post translated this month} other {# posts translated this month}}"
                  values={{ count: translatedThisMonth }}
                />
              </>
            )}
          </>
        )
      }
      control={
        <Switch
          id={id}
          checked={on}
          disabled={greyed || save.isPending}
          onCheckedChange={(next) => {
            if (next && state.blocked === 'plan') onNeedsUpgrade()
            else save.mutate(next)
          }}
        />
      }
    />
  )
}
