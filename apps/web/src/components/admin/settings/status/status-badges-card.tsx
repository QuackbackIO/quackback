import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { CopyButton } from '@/components/shared/copy-button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSectionLinks } from '@/lib/client/hooks/use-root-context'
import { statusComponentQueries } from '@/lib/client/queries/status'
import { sectionUrl } from '@/lib/shared/section-links'

const PAGE = '__page__'

/**
 * Badges: a small image of the page's state (or one monitor's) to embed in a
 * README or on a website, linking to the status page. Only monitors everyone
 * can see are offered: a badge always shows what an anonymous visitor sees.
 */
export function StatusBadgesCard() {
  const intl = useIntl()
  const links = useSectionLinks()
  const components = useQuery(statusComponentQueries.list())
  const [target, setTarget] = useState(PAGE)
  if (!links) return null

  const monitors = [
    ...(components.data?.ungrouped ?? []),
    ...(components.data?.groups.flatMap((g) => g.components) ?? []),
  ].filter((c) => c.visibility === 'everyone')

  const query = target === PAGE ? '' : `?monitor=${encodeURIComponent(target)}`
  const imageUrl = `${links.origins.primary}/api/v1/status/badge.svg${query}`
  const pageUrl = sectionUrl('status', '/status', links.origins)
  const alt = intl.formatMessage({
    id: 'admin.settings.status.badges.alt',
    defaultMessage: 'Status',
  })
  const snippets = [
    {
      id: 'markdown',
      label: intl.formatMessage({
        id: 'admin.settings.status.badges.markdown',
        defaultMessage: 'Markdown',
      }),
      value: `[![${alt}](${imageUrl})](${pageUrl})`,
    },
    {
      id: 'html',
      label: intl.formatMessage({
        id: 'admin.settings.status.badges.html',
        defaultMessage: 'HTML',
      }),
      value: `<a href="${pageUrl}"><img src="${imageUrl}" alt="${alt}"></a>`,
    },
  ]
  const copyLabel = intl.formatMessage({
    id: 'admin.settings.status.badges.copy',
    defaultMessage: 'Copy',
  })

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.status.badges.title',
        defaultMessage: 'Badges',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.status.badges.description',
        defaultMessage:
          'Show your status on a website or in a README. Add ?uptime=30d to show uptime too.',
      })}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger
              className="w-64"
              aria-label={intl.formatMessage({
                id: 'admin.settings.status.badges.for',
                defaultMessage: 'Badge for',
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={PAGE}>
                {intl.formatMessage({
                  id: 'admin.settings.status.badges.wholePage',
                  defaultMessage: 'Whole status page',
                })}
              </SelectItem>
              {monitors.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.publicName ?? m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <img src={imageUrl} alt={alt} height={20} data-badge-preview="" />
        </div>
        {snippets.map((snippet) => (
          <div key={snippet.id} className="space-y-1.5">
            <Label htmlFor={`status-badge-${snippet.id}`}>{snippet.label}</Label>
            <div className="flex gap-2">
              <Input
                id={`status-badge-${snippet.id}`}
                readOnly
                value={snippet.value}
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <CopyButton value={snippet.value} aria-label={`${copyLabel}: ${snippet.label}`} />
            </div>
          </div>
        ))}
      </div>
    </SettingsCard>
  )
}
