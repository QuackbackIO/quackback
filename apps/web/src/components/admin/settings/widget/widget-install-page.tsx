import { FormattedMessage, useIntl } from 'react-intl'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { Button, NewTabHint } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { WidgetConnectionRow } from '@/components/admin/settings/widget/widget-connection-row'
import { WidgetSigningSecret } from '@/components/admin/settings/widget/widget-signing-secret'
import { WidgetTokenExpiryNotice } from '@/components/admin/settings/widget/widget-token-expiry-notice'
import { copyWithFallback } from '@/components/admin/activation-action-button'
import { CopyAgentPromptButton } from '@/components/admin/settings/widget/copy-agent-prompt-button'
import {
  WIDGET_SKILL_REPO,
  buildWidgetInstallPrompt,
  buildWidgetInstallSnippet,
} from '@/lib/shared/widget/install-prompt'
import { widgetInstallPresence } from '@/lib/shared/widget/widget-origin'
import { settingsQueries } from '@/lib/client/queries/settings'
import { adminQueries } from '@/lib/client/queries/admin'
import { useMintWidgetInstallCode } from '@/lib/client/mutations/settings'
import { useBaseUrl } from '@/lib/client/hooks/use-root-context'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { settingsPageTitle } from '@/lib/shared/settings-pages'

export function WidgetInstallPage() {
  const intl = useIntl()
  const baseUrl = useBaseUrl()
  const secretQuery = useSuspenseQuery(settingsQueries.widgetSecret())
  // Seeded by the route loader. Read without suspending: the page is complete
  // without it, and it only decides whether the expiry notice shows.
  const configQuery = useQuery(settingsQueries.widgetConfig())
  const mintInstallCode = useMintWidgetInstallCode()
  // The install status is served only with member.view, which a custom role
  // may lack: such a viewer gets the install steps without the live status.
  const canReadStatus = usePermission(PERMISSIONS.MEMBER_VIEW)
  const statusQuery = useQuery({
    ...adminQueries.onboardingStatus(),
    enabled: canReadStatus,
    // Fresh for one poll: the status the page was just delivered with is not
    // fetched again on mount, while one cached by an earlier visit is.
    staleTime: 5_000,
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data?.hasWidgetInstalled) return 5_000
      if (data.widgetSdkNeedsUpdate) return 15_000
      return false
    },
  })
  const status: Partial<NonNullable<typeof statusQuery.data>> = statusQuery.data ?? {}
  const presence = widgetInstallPresence({
    connected: Boolean(status.hasWidgetInstalled),
    enabled: Boolean(status.hasWidgetEnabled),
    originHost: status.widgetOriginHost,
  })
  const installed = presence.tone !== 'idle'
  const [copyingSnippet, setCopyingSnippet] = useState(false)
  const snippet = useMemo(() => buildWidgetInstallSnippet(baseUrl ?? ''), [baseUrl])

  async function agentPrompt(): Promise<string> {
    try {
      const minted = await mintInstallCode.mutateAsync()
      return buildWidgetInstallPrompt(baseUrl ?? '', minted.code)
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.widget.installPage.couldNotCopyThe',
          defaultMessage: 'Could not copy the install prompt. Try again.',
        })
      )
      return ''
    }
  }

  async function copySnippet() {
    setCopyingSnippet(true)
    try {
      await copyWithFallback(snippet)
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.widget.installPage.copied',
          defaultMessage: 'Copied',
        })
      )
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.widget.installPage.copyFailedSelectThe',
          defaultMessage: 'Copy failed. Select the text and copy it manually.',
        })
      )
    } finally {
      setCopyingSnippet(false)
    }
  }

  const agentCta = (
    <>
      <CopyAgentPromptButton getPrompt={agentPrompt} disabled={mintInstallCode.isPending} />
      <p className="mt-3 text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.widget.installPage.agentHint"
          defaultMessage="The agent installs the widget and turns it on. You never paste the signing secret."
        />{' '}
        <a
          href={WIDGET_SKILL_REPO}
          target="_blank"
          rel="noreferrer"
          className={`${INLINE_LINK} text-[13px]`}
        >
          <FormattedMessage
            id="admin.settings.widget.installPage.whatTheAgentDoes"
            defaultMessage="What the agent does"
          />
          <NewTabHint />
        </a>
      </p>
    </>
  )

  const handInstall = (
    <InstallSection
      title={intl.formatMessage({
        id: 'admin.settings.widget.installPage.installWithoutAnAgent',
        defaultMessage: 'Install without an agent',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.widget.installPage.copyTheSnippetOr',
        defaultMessage: 'Copy the snippet, or add the npm package.',
      })}
    >
      <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-4 text-xs text-muted-foreground">
        <code>{snippet}</code>
      </pre>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => void copySnippet()} disabled={copyingSnippet}>
          <ClipboardDocumentIcon className="h-4 w-4" />
          {copyingSnippet
            ? intl.formatMessage({
                id: 'admin.settings.widget.installPage.copying',
                defaultMessage: 'Copying…',
              })
            : intl.formatMessage({
                id: 'admin.settings.widget.installPage.copySnippet',
                defaultMessage: 'Copy snippet',
              })}
        </Button>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.widget.installPage.npmHint"
          defaultMessage="Or add <code>@quackback/widget</code> and call <code>Quackback.init</code> with this instance URL."
          values={{
            code: (chunks: ReactNode) => (
              <code className="rounded bg-muted px-1 py-0.5" dir="ltr">
                {chunks}
              </code>
            ),
          }}
        />
      </p>
    </InstallSection>
  )

  const secretBlock = secretQuery.data ? (
    <>
      <WidgetSigningSecret secret={secretQuery.data} />
      <WidgetTokenExpiryNotice warning={configQuery.data?.tokenExpiryWarning} />
    </>
  ) : (
    <p className="text-sm text-muted-foreground">
      <FormattedMessage
        id="admin.settings.widget.installPage.secretLoadFailed"
        defaultMessage="Couldn't load the signing secret. Refresh this page."
      />
    </p>
  )

  const connectionRows = (
    <SettingRows>
      <SettingRow
        label={intl.formatMessage({
          id: 'admin.settings.widget.installPage.showOnYourWebsite',
          defaultMessage: 'Show on your website',
        })}
        description={
          status.hasWidgetEnabled
            ? intl.formatMessage({
                id: 'admin.settings.widget.installPage.showOn',
                defaultMessage: 'On. Change it in Widget settings.',
              })
            : intl.formatMessage({
                id: 'admin.settings.widget.installPage.showOff',
                defaultMessage: 'Off. Change it in Widget settings.',
              })
        }
        control={
          <Button asChild size="sm" variant="outline">
            <Link to="/admin/settings/widget">
              <FormattedMessage
                id="admin.settings.widget.installPage.widgetSettings"
                defaultMessage="Widget settings"
              />
            </Link>
          </Button>
        }
      />
      <WidgetConnectionRow
        label={intl.formatMessage({
          id: 'admin.settings.widget.installPage.widgetConnection',
          defaultMessage: 'Widget connection',
        })}
        status={status}
        enabled={Boolean(status.hasWidgetEnabled)}
        waiting={!installed}
      />
    </SettingRows>
  )

  return (
    <SettingsPage
      page="/admin/settings/widget/install"
      crumbs={[
        {
          label: settingsPageTitle(intl, '/admin/settings/widget', 'Widget'),
          to: '/admin/settings/widget',
        },
      ]}
    >
      {installed ? (
        <>
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.widget.installPage.status',
              defaultMessage: 'Status',
            })}
          >
            {connectionRows}
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.widget.installPage.addToAnotherSite',
              defaultMessage: 'Add to another site',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.installPage.orCopyAFresh',
              defaultMessage: 'Or copy a fresh prompt to update the widget.',
            })}
          >
            {agentCta}
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.widget.installPage.signingSecret',
              defaultMessage: 'Signing secret',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.installPage.onlyIfYouInstall',
              defaultMessage: 'Only if you install by hand or need to rotate it.',
            })}
          >
            {secretBlock}
          </SettingsCard>

          <SettingsCard flush>{handInstall}</SettingsCard>
        </>
      ) : (
        <>
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.widget.installPage.step1Title',
              defaultMessage: '1. Copy the prompt for your agent',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.installPage.step1Description',
              defaultMessage: 'Paste it into the coding agent in your app.',
            })}
          >
            {agentCta}
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.widget.installPage.step2Title',
              defaultMessage: '2. Open a page on your site',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.widget.installPage.step2Description',
              defaultMessage: 'After the agent finishes. Localhost is fine.',
            })}
          >
            {canReadStatus ? connectionRows : null}
          </SettingsCard>

          <SettingsCard flush>
            {handInstall}
            <div className="border-t border-border/50">
              <InstallSection
                title={intl.formatMessage({
                  id: 'admin.settings.widget.installPage.signingSecret',
                  defaultMessage: 'Signing secret',
                })}
                description={intl.formatMessage({
                  id: 'admin.settings.widget.installPage.skipThisUnlessYou',
                  defaultMessage: 'Skip this unless you are installing by hand.',
                })}
              >
                {secretBlock}
              </InstallSection>
            </div>
          </SettingsCard>
        </>
      )}
    </SettingsPage>
  )
}

/** A disclosure row: title and description on the left, the chevron on the right. */
function InstallSection({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-start sm:px-6">
        <span>
          <span className="block text-sm font-medium">{title}</span>
          {description && (
            <span className="mt-0.5 block text-[13px] text-muted-foreground">{description}</span>
          )}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[panel-open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-4 pb-4 pt-1 sm:px-6">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
