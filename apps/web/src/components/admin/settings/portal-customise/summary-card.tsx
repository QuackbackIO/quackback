import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { ClientOnly, Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { portalPreviewSrc } from '@/lib/shared/portal-preview-src'
import type { SummaryRow } from './summary'
import { cornersWord } from './corners-word'

/**
 * A summary row as the card shows it: its name, its value and a swatch. A
 * colour code reads left to right in every language.
 */
export function summaryRowWords(
  intl: IntlShape,
  row: SummaryRow
): { label: string; value: string; swatch?: string; ltr?: boolean } {
  const label = intl.formatMessage(
    {
      id: 'admin.settings.portal.summary.label',
      defaultMessage:
        '{key, select, header {Header} mode {Light and dark} primary {Main colour} background {Background} font {Font} corners {Corners} nav {Navigation} welcome {Welcome message} other {Advanced CSS}}',
    },
    { key: row.key }
  )
  switch (row.key) {
    case 'header':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.header',
            defaultMessage: '{shows, select, logo {Logo} icon {Icon and name} other {Name}}',
          },
          { shows: row.shows }
        ),
      }
    case 'mode':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.mode',
            defaultMessage: '{mode, select, light {Light} dark {Dark} other {Visitor chooses}}',
          },
          { mode: row.mode }
        ),
      }
    case 'primary':
      return { label, value: row.value, swatch: row.swatch, ltr: true }
    case 'background':
      return {
        label,
        value: row.auto
          ? intl.formatMessage({ id: 'admin.settings.portal.summary.auto', defaultMessage: 'Auto' })
          : row.value,
        swatch: row.swatch,
        ltr: !row.auto,
      }
    case 'font':
      return { label, value: row.value }
    case 'corners':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.corners',
            defaultMessage:
              '{corners}, {buttons, select, corners {matching buttons} other {pill buttons}}',
          },
          { corners: cornersWord(intl, row.radius), buttons: row.buttons }
        ),
      }
    case 'nav':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.nav',
            defaultMessage: '{tabs, plural, one {# tab} other {# tabs}}',
          },
          { tabs: row.tabs }
        ),
      }
    case 'welcome':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.welcome',
            defaultMessage: '{shown, select, yes {Shown} other {Off}}',
          },
          { shown: row.shown ? 'yes' : 'no' }
        ),
      }
    case 'css':
      return {
        label,
        value: intl.formatMessage(
          {
            id: 'admin.settings.portal.summary.css',
            defaultMessage: '{own, select, yes {Own rules} other {Theme only}}',
          },
          { own: row.own ? 'yes' : 'no' }
        ),
      }
  }
}

/** The thumbnail renders the home page at desktop width, scaled to fit. */
const THUMB = { width: 320, height: 200, page: 1280 }
const THUMB_SCALE = THUMB.width / THUMB.page

/**
 * Settings > Portal's one card: a picture of the live home page, what is
 * set, and the way into Customise.
 */
export function PortalSummaryCard({ summary }: { summary: SummaryRow[] }) {
  const intl = useIntl()
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.portal.summaryCard.lookAndNavigation',
        defaultMessage: 'Look and navigation',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.portal.summaryCard.logoColoursTypeTabs',
        defaultMessage:
          'Logo, colours, type, tabs and the welcome message. Also applied to the embedded widget.',
      })}
      action={
        <Button size="sm" asChild>
          <Link to="/admin/settings/portal/customise">
            <FormattedMessage
              id="admin.settings.portal.summaryCard.customise"
              defaultMessage="Customise"
            />
          </Link>
        </Button>
      }
    >
      <div className="flex flex-col gap-6 md:flex-row md:items-start">
        <div
          className="ph-no-capture relative shrink-0 overflow-hidden rounded-lg border border-border bg-background"
          style={{ width: THUMB.width, height: THUMB.height }}
          aria-hidden="true"
        >
          {/* The published home page, never interactive; it waits for hydration. */}
          <ClientOnly>
            <iframe
              src={portalPreviewSrc('light', '/')}
              title={intl.formatMessage({
                id: 'admin.settings.portal.summaryCard.portalThumbnail',
                defaultMessage: 'Portal thumbnail',
              })}
              tabIndex={-1}
              loading="lazy"
              className="pointer-events-none origin-top-left border-0"
              style={{
                width: THUMB.page,
                height: THUMB.height / THUMB_SCALE,
                transform: `scale(${THUMB_SCALE})`,
              }}
            />
          </ClientOnly>
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          {summary.map((summaryRow) => {
            const row = summaryRowWords(intl, summaryRow)
            return (
              <div key={summaryRow.key} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="flex min-w-0 items-center gap-2">
                  {row.swatch ? (
                    <span
                      aria-hidden="true"
                      className="size-3.5 shrink-0 rounded-full border border-border/70"
                      style={{ backgroundColor: row.swatch }}
                    />
                  ) : null}
                  <span className="truncate" dir={row.ltr ? 'ltr' : undefined}>
                    {row.value}
                  </span>
                </dd>
              </div>
            )
          })}
        </dl>
      </div>
    </SettingsCard>
  )
}
