/**
 * Settings > Portal's summary of what is live, row by row, read the way the
 * Customise page reads it.
 */
import { type ThemeConfig, type ThemeMode } from '@/lib/shared/theme'
import { customFontStack } from '@/lib/shared/theme/fonts'
import { advancedCssRemainder } from '@/lib/shared/theme/readable-css'
import { isAutoColour } from '@/lib/shared/theme/colour-setters'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { seedNavEditorItems } from '@/lib/shared/portal-header-nav'
import type { PortalConfig } from '@/lib/shared/types/settings'
import { buildInitialCss, fontOf, palettesOf, radiusOf } from '@/lib/shared/theme/theme-css'
import { hexOrNull, pickedHex } from './picked-hex'
import { fontName } from './font-shape-names'

/**
 * One row of the summary, as values the page words in the teammate's language:
 * the server builds it, so it holds no words of its own.
 */
export type SummaryRow =
  | { key: 'header'; shows: 'logo' | 'icon' | 'name' }
  | { key: 'mode'; mode: ThemeMode }
  | { key: 'primary'; value: string; swatch: string }
  | { key: 'background'; auto: boolean; value: string; swatch: string }
  | { key: 'font'; value: string }
  | { key: 'corners'; radius: number; buttons: 'corners' | 'pill' }
  | { key: 'nav'; tabs: number }
  | { key: 'welcome'; shown: boolean }
  | { key: 'css'; own: boolean }

export function portalSummary(live: {
  theme: ThemeConfig
  customCss: string
  portal: Partial<Pick<PortalConfig, 'nav' | 'welcomeCard'>>
  logoUrl: string | null
  headerLogo: { url: string | null; displayMode: string | null } | null
  /** Built-in tabs whose product is off. */
  gatedTypes: ReadonlySet<string>
}): SummaryRow[] {
  const themeMode = live.theme.themeMode ?? 'user'
  const cssText = buildInitialCss(live.customCss, live.theme)
  const mode = themeMode === 'dark' ? 'dark' : 'light'
  const palette = palettesOf(cssText)[mode]
  const primary = pickedHex(palette, 'primary') ?? ''
  const background = hexOrNull(palette.background) ?? ''
  const backgroundAuto = isAutoColour(palette, 'background', mode)
  const tabs = seedNavEditorItems(live.portal.nav).filter(
    (item) =>
      item.enabled !== false &&
      !live.gatedTypes.has(item.type) &&
      (item.type !== 'link' || item.url)
  ).length
  const welcome = live.portal.welcomeCard?.body
  // What the header shows, as the Header and tabs section's tiles name it.
  const header =
    live.headerLogo?.displayMode === 'custom_logo' && live.headerLogo.url
      ? 'logo'
      : live.logoUrl
        ? 'icon'
        : 'name'

  return [
    { key: 'header', shows: header },
    { key: 'mode', mode: themeMode },
    { key: 'primary', value: primary, swatch: primary },
    { key: 'background', auto: backgroundAuto, value: background, swatch: background },
    {
      key: 'font',
      // An uploaded family, when the theme writes it; else the font in use.
      value: customFontStack(live.theme.customFont)
        ? live.theme.customFont!.family
        : fontName(fontOf(cssText, themeMode)),
    },
    {
      key: 'corners',
      radius: radiusOf(cssText, themeMode),
      buttons: live.theme.buttonShape === 'corners' ? 'corners' : 'pill',
    },
    { key: 'nav', tabs },
    { key: 'welcome', shown: !!welcome && !isEmptyTiptapDoc(welcome) },
    { key: 'css', own: !!advancedCssRemainder(live.customCss).trim() },
  ]
}
