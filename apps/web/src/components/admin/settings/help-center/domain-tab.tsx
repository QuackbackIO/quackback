import { useState } from 'react'
import { useIntl } from 'react-intl'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Switch } from '@/components/ui/switch'
import { useUpdateHelpCenterSeo } from '@/lib/client/mutations/settings'
import type { HelpCenterConfig } from '@/lib/shared/types/settings'
import { SectionDomainSettingsCard } from '@/components/admin/settings/section-domain-card'

interface DomainTabProps {
  config: HelpCenterConfig
}

export function DomainTab({ config }: DomainTabProps) {
  return (
    <div className="space-y-6">
      <SectionDomainSettingsCard section="help" />
      <IndexingCard indexable={config.seo.indexable} />
    </div>
  )
}

function IndexingCard({ indexable }: { indexable: boolean }) {
  const intl = useIntl()
  const updateSeo = useUpdateHelpCenterSeo()
  const [checked, setChecked] = useState(indexable)

  function handleChange(next: boolean) {
    setChecked(next)
    updateSeo.mutate({ indexable: next }, { onError: () => setChecked(!next) })
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.indexingTitle',
        defaultMessage: 'Indexing',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.indexingDescription',
        defaultMessage: 'Control whether search engines can crawl /hc.',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.channels.helpCenterDomains.indexable',
            defaultMessage: 'Allow search engines to index the help center',
          })}
          htmlFor="hc-indexable"
          description={intl.formatMessage({
            id: 'admin.settings.channels.helpCenterDomains.indexableDescription',
            defaultMessage:
              'Off adds a noindex tag to every /hc page and removes it from the sitemap and robots.txt',
          })}
          control={<Switch id="hc-indexable" checked={checked} onCheckedChange={handleChange} />}
        />
      </SettingRows>
    </SettingsCard>
  )
}
