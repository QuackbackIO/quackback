/**
 * The languages the workspace offers its customers: the default one, which
 * the team writes in, and the others in the order they were added.
 */
import { lazy, Suspense, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { XMarkIcon } from '@heroicons/react/24/solid'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { useBillingEnabled, useProductEnabled } from '@/lib/client/hooks/use-root-context'
import {
  addLanguageFn,
  removeLanguageFn,
  updateLanguageSettingsFn,
} from '@/lib/server/functions/language-settings-changes'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/languages'
import type {
  LanguageSettingsView,
  SupportedLanguageView,
} from '@/lib/shared/language-settings-view'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { LanguagePickerDialog } from './language-picker-dialog'
import { useLanguageNames } from './use-language-name'
import { useSaveLanguages } from './use-language-settings'

// The confirmation loads when a new default language is picked, not with the page.
const MainLanguageConfirm = lazy(() => import('./main-language-confirm'))

type Open =
  { dialog: 'add' | 'default' } | { dialog: 'confirmDefault' | 'remove'; language: SupportedLocale }

export function SupportedLanguagesCard({ view }: { view: LanguageSettingsView }) {
  const intl = useIntl()
  const { name } = useLanguageNames()
  const [open, setOpen] = useState<Open | null>(null)
  const close = () => setOpen(null)
  const add = useSaveLanguages((language: SupportedLocale) => addLanguageFn({ data: { language } }))
  const remove = useSaveLanguages((language: SupportedLocale) =>
    removeLanguageFn({ data: { language } })
  )
  const setDefault = useSaveLanguages((defaultLanguage: SupportedLocale) =>
    updateLanguageSettingsFn({ data: { defaultLanguage } })
  )

  const main = view.defaultLanguage
  const listed = [main, ...view.languages.map((l) => l.language)]
  const full = view.limit !== null && listed.length >= view.limit

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.language.supported.title',
        defaultMessage: 'Supported languages',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.language.supported.description',
        defaultMessage: 'The languages you offer your customers.',
      })}
      action={
        full ? (
          <LimitReached used={listed.length} limit={view.limit!} />
        ) : (
          <Button size="sm" disabled={add.isPending} onClick={() => setOpen({ dialog: 'add' })}>
            <FormattedMessage id="admin.settings.language.add" defaultMessage="Add language" />
          </Button>
        )
      }
    >
      <SettingRows>
        <SettingRow
          label={<OwnName language={main} />}
          badge={
            <Badge variant="secondary" size="sm">
              <FormattedMessage id="admin.settings.language.default" defaultMessage="Default" />
            </Badge>
          }
          control={
            <Button
              variant="ghost"
              size="sm"
              disabled={setDefault.isPending}
              onClick={() => setOpen({ dialog: 'default' })}
            >
              <FormattedMessage
                id="admin.settings.language.changeDefault"
                defaultMessage="Change default"
              />
            </Button>
          }
        />
        {view.languages.map((l) => (
          <LanguageRow
            key={l.language}
            row={l}
            removing={remove.isPending}
            onRemove={() => setOpen({ dialog: 'remove', language: l.language as SupportedLocale })}
          />
        ))}
      </SettingRows>

      {open?.dialog === 'add' && (
        <LanguagePickerDialog
          title={intl.formatMessage({
            id: 'admin.settings.language.addTitle',
            defaultMessage: 'Add a language',
          })}
          exclude={listed}
          onPick={(language) => {
            add.mutate(language)
            close()
          }}
          onClose={close}
        />
      )}
      {open?.dialog === 'default' && (
        <LanguagePickerDialog
          title={intl.formatMessage({
            id: 'admin.settings.language.changeDefaultTitle',
            defaultMessage: 'Change default language',
          })}
          exclude={[main]}
          onPick={(language) => setOpen({ dialog: 'confirmDefault', language })}
          onClose={close}
        />
      )}
      {open?.dialog === 'confirmDefault' && (
        <Suspense fallback={null}>
          <MainLanguageConfirm
            to={open.language}
            onClose={close}
            onConfirm={async (language) => {
              await setDefault.mutateAsync(language)
              close()
            }}
          />
        </Suspense>
      )}
      {open?.dialog === 'remove' && (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && close()}
          title={intl.formatMessage(
            { id: 'admin.settings.language.remove.title', defaultMessage: 'Remove {language}?' },
            { language: name(open.language) }
          )}
          description={intl.formatMessage(
            {
              id: 'admin.settings.language.remove.body',
              defaultMessage:
                'Readers see {default} instead. Your {language} translations are kept and come back if you add it again.',
            },
            { default: name(main), language: name(open.language) }
          )}
          confirmLabel={intl.formatMessage({
            id: 'admin.settings.language.remove.action',
            defaultMessage: 'Remove',
          })}
          onConfirm={async () => {
            await remove.mutateAsync(open.language)
            close()
          }}
        />
      )}
    </SettingsCard>
  )
}

/** A language in itself, then in the page's language when that reads differently. */
function OwnName({ language }: { language: string }) {
  return (
    <span lang={language} dir="auto">
      {LOCALE_NATIVE_NAMES[language as SupportedLocale] ?? language}
    </span>
  )
}

function LanguageRow({
  row,
  removing,
  onRemove,
}: {
  row: SupportedLanguageView
  removing: boolean
  onRemove: () => void
}) {
  const intl = useIntl()
  const { name } = useLanguageNames()
  const named = name(row.language)
  return (
    <SettingRow
      label={
        <span className="flex flex-wrap items-center gap-x-2">
          <OwnName language={row.language} />
          {named !== LOCALE_NATIVE_NAMES[row.language as SupportedLocale] && (
            <span className="font-normal text-muted-foreground">{named}</span>
          )}
        </span>
      }
      badge={
        row.held ? (
          <Badge variant="secondary" size="sm">
            <FormattedMessage id="admin.settings.language.locked" defaultMessage="Locked" />
          </Badge>
        ) : undefined
      }
      control={
        <>
          <ToReview row={row} />
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={intl.formatMessage(
              { id: 'admin.settings.language.removeLanguage', defaultMessage: 'Remove {language}' },
              { language: named }
            )}
            disabled={removing}
            onClick={onRemove}
          >
            <XMarkIcon className="size-4" />
          </Button>
        </>
      }
    />
  )
}

/** How many translations wait for a review, linked to a list that shows them. */
function ToReview({ row }: { row: SupportedLanguageView }) {
  const helpCenter = useProductEnabled('helpCenter')
  const canEditArticles = usePermission(PERMISSIONS.HELP_CENTER_MANAGE)
  const changelog = useProductEnabled('changelog')
  const canEditChangelog = usePermission(PERMISSIONS.CHANGELOG_MANAGE)
  const text = (count: number) => (
    <FormattedMessage
      id="admin.settings.language.toReview"
      defaultMessage="{count, number} to review"
      values={{ count }}
    />
  )
  const link = 'text-[13px] text-foreground underline-offset-4 hover:underline'
  const { toReview } = row
  if (toReview.articles > 0 && helpCenter && canEditArticles) {
    return (
      <Link
        to="/admin/help-center"
        search={{ languages: 'to_review', language: row.language }}
        className={link}
      >
        {text(toReview.articles)}
      </Link>
    )
  }
  if (toReview.changelog > 0 && changelog && canEditChangelog) {
    return (
      <Link to="/admin/changelog" className={link}>
        {text(toReview.changelog)}
      </Link>
    )
  }
  const total = toReview.articles + toReview.changelog
  return total > 0 && <span className="text-[13px] text-muted-foreground">{text(total)}</span>
}

/** In place of Add language once the plan has no room for another one. */
function LimitReached({ used, limit }: { used: number; limit: number }) {
  const billingEnabled = useBillingEnabled()
  const canManageBilling = usePermission(PERMISSIONS.BILLING_MANAGE)
  return (
    <div className="flex items-center gap-3">
      <span className="text-[13px] text-muted-foreground">
        <FormattedMessage
          id="admin.settings.language.limit"
          defaultMessage="{used, number} of {limit, plural, one {# language} other {# languages}}"
          values={{ used, limit }}
        />
      </span>
      {billingEnabled && canManageBilling && (
        <Button asChild size="sm" variant="outline">
          <Link
            to="/admin/settings/billing"
            search={{ checkout: undefined, billing_error: undefined }}
          >
            <FormattedMessage id="admin.settings.language.upgrade" defaultMessage="Upgrade" />
          </Link>
        </Button>
      )}
    </div>
  )
}
