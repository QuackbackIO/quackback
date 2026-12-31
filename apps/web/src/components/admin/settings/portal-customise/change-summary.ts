/**
 * What one change did to the draft, in plain words. The chat's reply and the
 * preview's outlines both come from this comparison of the draft before and
 * after a change, so they say what happened, never what a model said it did.
 */
import type { IntlShape } from 'react-intl'
import { tryCssColorToHex } from '@/lib/shared/theme'
import { expandTheme } from '@/lib/shared/theme/expand'
import { type ColourMode, type ColourRole } from '@/lib/shared/theme/colour-setters'
import { luminance } from '@/lib/shared/theme/colour-setters'
import type { PreviewEditTarget } from '@/components/public/preview-draft-context'
import type { PortalNavItemConfig } from '@/lib/shared/types/settings'
import { builtInNavDefinition, type PortalBuiltInNavType } from '@/lib/shared/portal-header-nav'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { colourName, colourWords } from './colour-name'
import { pickedHex } from './colours'
import type { SectionId } from './pages'
import {
  draftFontName,
  draftHeadingName,
  draftPalette,
  draftRadius,
  SAME_AS_TEXT,
  darkKeyOf,
  shownName,
  showsWide,
  type PortalDraft,
} from './portal-draft'

export interface ChangeLine {
  text: string
  /** A colour to show beside the line, as hex. */
  swatch?: string
  /** A line about corners shows that shape as an outline, never a colour. */
  swatchShape?: 'square' | 'round' | 'pill'
  /** The part of the preview the change shows on; none for a change that is everywhere. */
  target?: PreviewEditTarget
  /** The panel section that makes this change, which the reply's line opens. */
  section: SectionId
}

export interface ChangeSummary {
  /** Each setting that changed, in page order. */
  lines: ChangeLine[]
  /** What the editor changed on its own to keep the result readable. */
  adjustments: string[]
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const hexOf = (colour: string | undefined) => (colour ? tryCssColorToHex(colour) : null)
const nameOf = (intl: IntlShape, hex: string) => {
  const name = colourName(hex)
  return name ? colourWords(intl, name) : hex
}

/** A tab's name: the one the workspace gave it, or the built-in tab's own. */
function tabName(intl: IntlShape, tab: Pick<PortalNavItemConfig, 'type' | 'label'>): string {
  if (tab.label) return tab.label
  const builtIn = builtInNavDefinition(tab.type as PortalBuiltInNavType)
  return builtIn
    ? intl.formatMessage({ id: builtIn.messageId, defaultMessage: builtIn.defaultMessage })
    : tab.type
}

/** The colours a reply names; the header last, as the Colours section lists them. */
const COLOURS: ReadonlyArray<{ role: ColourRole; target?: PreviewEditTarget }> = [
  { role: 'primary', target: 'colours' },
  { role: 'background' },
  { role: 'foreground' },
  { role: 'header', target: 'header' },
]

/** The sides a portal shows: one when it is light or dark only. */
function sidesOf(draft: PortalDraft): ColourMode[] {
  return draft.themeMode === 'user' ? ['light', 'dark'] : [draft.themeMode]
}

function colourLines(intl: IntlShape, before: PortalDraft, after: PortalDraft): ChangeLine[] {
  if (before.cssText === after.cssText) return []
  const sides = sidesOf(after)
  const lines: ChangeLine[] = []
  for (const { role, target } of COLOURS) {
    const now = sides.map((side) => ({
      side,
      was: pickedHex(draftPalette(before, side), role),
      hex: pickedHex(draftPalette(after, side), role),
    }))
    const changed = now.filter(({ was, hex }) => was !== hex)
    if (changed.length === 0) continue
    // One line when every side the portal shows took the same colour.
    const together =
      changed.length === sides.length && changed.every((c) => c.hex === changed[0]!.hex)
    for (const { side, hex } of together ? changed.slice(0, 1) : changed) {
      lines.push({
        // Only the header has no colour of its own: it is the page's then.
        text: hex
          ? intl.formatMessage(
              {
                id: 'admin.settings.portal.changeSummary.colourNow',
                defaultMessage:
                  '{role, select, primary {Main colour} background {Background} foreground {Text} other {Header}} is now {colour}{side, select, light { in light mode} dark { in dark mode} other {}}',
              },
              { role, colour: nameOf(intl, hex), side: together ? 'both' : side }
            )
          : intl.formatMessage(
              {
                id: 'admin.settings.portal.changeSummary.colourPage',
                defaultMessage:
                  '{role, select, primary {Main colour} background {Background} foreground {Text} other {Header}} matches the page again{side, select, light { in light mode} dark { in dark mode} other {}}',
              },
              { role, side: together ? 'both' : side }
            ),
        ...(hex ? { swatch: hex } : {}),
        ...(target ? { target } : {}),
        section: 'colours',
      })
    }
  }
  return lines
}

/** The corner radius, as a key the reply's words choose by. */
function cornersKey(rem: number): 'square' | 'slight' | 'soft' | 'round' {
  if (rem === 0) return 'square'
  if (rem <= 0.25) return 'slight'
  if (rem <= 0.5) return 'soft'
  return 'round'
}

const shown = (nav: PortalNavItemConfig[]) => nav.filter((item) => item.enabled !== false)

function tabLines(
  intl: IntlShape,
  before: PortalNavItemConfig[],
  after: PortalNavItemConfig[]
): string[] {
  const tabDisplayName = (tab: PortalNavItemConfig) => tabName(intl, tab)
  if (same(before, after)) return []
  const lines: string[] = []
  const was = new Map(before.map((item) => [item.id, item]))
  const ids = new Set(after.map((item) => item.id))
  for (const item of after) {
    const old = was.get(item.id)
    if (!old) {
      lines.push(
        intl.formatMessage(
          { id: 'admin.settings.portal.changeSummary.tabAdded', defaultMessage: '{tab} tab added' },
          { tab: tabDisplayName(item) }
        )
      )
      continue
    }
    if (tabDisplayName(old) !== tabDisplayName(item)) {
      lines.push(
        intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.tabRenamed',
            defaultMessage: '{old} is now called {tab}',
          },
          { old: tabDisplayName(old), tab: tabDisplayName(item) }
        )
      )
    }
    if ((old.enabled !== false) !== (item.enabled !== false)) {
      lines.push(
        intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.tabShown',
            defaultMessage: '{shown, select, yes {{tab} is now shown} other {{tab} is now hidden}}',
          },
          { tab: tabDisplayName(item), shown: item.enabled !== false ? 'yes' : 'no' }
        )
      )
    }
  }
  for (const item of before)
    if (!ids.has(item.id))
      lines.push(
        intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.tabRemoved',
            defaultMessage: '{tab} tab removed',
          },
          { tab: tabDisplayName(item) }
        )
      )

  // The order of the tabs that show both before and after.
  const order = shown(after).filter(
    (item) => was.get(item.id)?.enabled !== false && was.has(item.id)
  )
  const orderIds = new Set(order.map((item) => item.id))
  const oldOrder = shown(before).filter((item) => orderIds.has(item.id))
  if (order.some((item, i) => item.id !== oldOrder[i]?.id)) {
    const [first, last] = [order[0]!, order.at(-1)!]
    if (first.id !== oldOrder[0]!.id)
      lines.push(
        intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.tabFirst',
            defaultMessage: '{tab} is now first',
          },
          { tab: tabDisplayName(first) }
        )
      )
    else if (last.id !== oldOrder.at(-1)!.id)
      lines.push(
        intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.tabLast',
            defaultMessage: '{tab} is now last',
          },
          { tab: tabDisplayName(last) }
        )
      )
    else
      lines.push(
        intl.formatMessage({
          id: 'admin.settings.portal.changeSummary.tabOrder',
          defaultMessage: 'Tabs are in a new order',
        })
      )
  }
  // A change the words above do not cover (a link's address, say).
  return lines.length > 0
    ? lines
    : [
        intl.formatMessage({
          id: 'admin.settings.portal.changeSummary.tabsUpdated',
          defaultMessage: 'Tabs updated',
        }),
      ]
}

/**
 * What the header bar's own colour made the editor change: the bar's text
 * and tabs, and the main button when it is turned over to stay visible.
 */
function headerAdjustments(intl: IntlShape, before: PortalDraft, after: PortalDraft): string[] {
  if (before.cssText === after.cssText) return []
  // One line per adjustment and shade, however many sides made it: the text
  // and tabs once (named on the first side's header), the button once, with
  // "too" when the text changed to the same shade on any side.
  const text = new Map<'dark' | 'white', string>()
  const button = new Map<'dark' | 'white', boolean>()
  for (const side of sidesOf(after)) {
    const now = expandTheme(draftPalette(after, side), { mode: side })
    const header = hexOf(now.header)
    if (!header) continue
    const was = expandTheme(draftPalette(before, side), { mode: side })
    const fore = hexOf(now.headerForeground)
    const textChanged = fore !== hexOf(was.headerForeground ?? was.foreground)
    const word = fore && luminance(fore) < 0.2 ? 'dark' : 'white'
    if (textChanged && !text.has(word)) text.set(word, nameOf(intl, header))
    // Turned over: the bar's text is the button's fill, in place of the main colour.
    const turned = hexOf(now.headerPrimary) !== hexOf(now.primary)
    const wasTurned = !!hexOf(was.header) && hexOf(was.headerPrimary) !== hexOf(was.primary)
    if (turned && !wasTurned) button.set(word, button.get(word) === true || textChanged)
  }
  return [
    ...[...text].map(([word, header]) =>
      intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.headerText',
          defaultMessage:
            "The header's text and tabs are now {shade, select, dark {dark} other {white}} so they read on {header}.",
        },
        { shade: word, header }
      )
    ),
    ...[...button].map(([word, withText]) =>
      intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.headerButton',
          defaultMessage:
            "{too, select, yes {The header's button is now {shade, select, dark {dark} other {white}} too, so it stands out.} other {The header's button is now {shade, select, dark {dark} other {white}} so it stands out.}}",
        },
        { shade: word, too: withText && text.has(word) ? 'yes' : 'no' }
      )
    ),
  ]
}

/** What changed between two drafts, and what the editor adjusted because of it. */
export function summariseChange(
  intl: IntlShape,
  before: PortalDraft,
  after: PortalDraft
): ChangeSummary {
  if (before === after) return { lines: [], adjustments: [] }
  const lines: ChangeLine[] = []
  if (before.themeMode !== after.themeMode)
    lines.push({
      text: intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.themeMode',
          defaultMessage:
            '{mode, select, light {The portal is now light only} dark {The portal is now dark only} other {Visitors can now choose light or dark}}',
        },
        { mode: after.themeMode }
      ),
      section: 'colours',
    })
  lines.push(...colourLines(intl, before, after))
  if (draftFontName(before) !== draftFontName(after)) {
    lines.push({
      text: intl.formatMessage(
        { id: 'admin.settings.portal.changeSummary.font', defaultMessage: 'Font is now {font}' },
        { font: draftFontName(after) }
      ),
      section: 'font',
    })
  }
  // A font is everywhere: the reply says it, and no one part is outlined.
  const headings = draftHeadingName(after)
  if (draftHeadingName(before) !== headings) {
    lines.push({
      text:
        headings === SAME_AS_TEXT
          ? intl.formatMessage({
              id: 'admin.settings.portal.changeSummary.headingsSame',
              defaultMessage: 'Headings match the text font again',
            })
          : intl.formatMessage(
              {
                id: 'admin.settings.portal.changeSummary.headings',
                defaultMessage: 'Headings are now set in {font}',
              },
              { font: headings }
            ),
      section: 'font',
    })
  }
  if (before.cardStyle !== after.cardStyle) {
    lines.push({
      text: intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.cardStyle',
          defaultMessage:
            '{style, select, shadow {Cards now have a shadow} flat {Cards are now flat} other {Cards have a border again}}',
        },
        { style: after.cardStyle }
      ),
      target: 'type',
      section: 'font',
    })
  }

  const radius = draftRadius(after)
  const logoUpdated = intl.formatMessage({
    id: 'admin.settings.portal.changeSummary.logoUpdated',
    defaultMessage: 'Logo updated',
  })
  const corners = cornersKey(radius)
  const cornersMoved = draftRadius(before) !== radius
  const buttonsMoved = before.buttonShape !== after.buttonShape
  const pill = after.buttonShape === 'pill'
  const shape: ChangeLine['swatchShape'] = radius === 0 ? 'square' : 'round'
  // Asked together ("square buttons"), corners and buttons read as one change.
  if (cornersMoved && buttonsMoved && !pill) {
    lines.push({
      text: intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.cornersAndButtons',
          defaultMessage:
            '{corners, select, square {Corners and buttons are now square} slight {Corners and buttons are now slightly rounded} soft {Corners and buttons are now softly rounded} other {Corners and buttons are now round}}',
        },
        { corners }
      ),
      swatchShape: shape,
      target: 'colours',
      section: 'font',
    })
  } else {
    if (cornersMoved)
      lines.push({
        text: intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.corners',
            defaultMessage:
              '{corners, select, square {Corners are now square} slight {Corners are now slightly rounded} soft {Corners are now softly rounded} other {Corners are now round}}',
          },
          { corners }
        ),
        swatchShape: shape,
        target: 'colours',
        section: 'font',
      })
    if (buttonsMoved)
      lines.push({
        text: intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.buttons',
            defaultMessage:
              '{corners, select, pill {Buttons are now pill shaped} square {Buttons have square corners} slight {Buttons have slightly rounded corners} soft {Buttons have softly rounded corners} other {Buttons have round corners}}',
          },
          { corners: pill ? 'pill' : corners }
        ),
        swatchShape: pill ? 'pill' : shape,
        target: 'colours',
        section: 'font',
      })
  }

  if (shownName(before) !== shownName(after)) {
    lines.push({
      text: intl.formatMessage(
        {
          id: 'admin.settings.portal.changeSummary.portalName',
          defaultMessage: 'Portal name is now {name}',
        },
        { name: shownName(after) }
      ),
      target: 'logo',
      section: 'header',
    })
  }
  if (before.logo.wideKey !== after.logo.wideKey) {
    lines.push({ text: logoUpdated, target: 'logo', section: 'header' })
  } else if (showsWide(before) !== showsWide(after)) {
    // The same logo, the header's other choice: named as its tiles are.
    lines.push({
      text: showsWide(after)
        ? intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.headerLogo',
            defaultMessage: 'Header now shows the logo',
          })
        : intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.headerIconName',
            defaultMessage: 'Header now shows the icon and name',
          }),
      target: 'logo',
      section: 'header',
    })
  } else if (before.logo.mode !== after.logo.mode) {
    lines.push({ text: logoUpdated, target: 'logo', section: 'header' })
  } else if (darkKeyOf(before) !== darkKeyOf(after)) {
    lines.push({
      text: darkKeyOf(after)
        ? intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.darkLogoAdded',
            defaultMessage: 'Dark mode logo added',
          })
        : intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.darkLogoRemoved',
            defaultMessage: 'Dark mode logo removed',
          }),
      target: 'logo',
      section: 'header',
    })
  }
  if (!same(before.logo.icon, after.logo.icon))
    lines.push({
      text: intl.formatMessage({
        id: 'admin.settings.portal.changeSummary.iconUpdated',
        defaultMessage: 'Icon updated',
      }),
      target: 'logo',
      section: 'header',
    })
  for (const text of tabLines(intl, before.nav, after.nav))
    lines.push({ text, target: 'nav', section: 'header' })
  if (!same(before.welcomeBody, after.welcomeBody)) {
    lines.push({
      text: isEmptyTiptapDoc(after.welcomeBody)
        ? intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.welcomeHidden',
            defaultMessage: 'Welcome message is now hidden',
          })
        : intl.formatMessage({
            id: 'admin.settings.portal.changeSummary.welcomeUpdated',
            defaultMessage: 'Welcome message updated',
          }),
      target: 'welcome',
      section: 'welcome',
    })
  }
  const [a, b] = [before.helpCenter, after.helpCenter]
  if (a && b) {
    if (a.homepageTitle !== b.homepageTitle) {
      lines.push({
        text: intl.formatMessage(
          {
            id: 'admin.settings.portal.changeSummary.hcTitle',
            defaultMessage: 'Help Center title is now “{title}”',
          },
          { title: b.homepageTitle }
        ),
        target: 'hc-home',
        section: 'hc-home',
      })
    }
    if (a.homepageDescription !== b.homepageDescription) {
      lines.push({
        text: intl.formatMessage({
          id: 'admin.settings.portal.changeSummary.hcDescription',
          defaultMessage: 'Help Center description updated',
        }),
        target: 'hc-home',
        section: 'hc-home',
      })
    }
    if (!same(a.headerLinks, b.headerLinks)) {
      lines.push({
        text: intl.formatMessage({
          id: 'admin.settings.portal.changeSummary.hcLinks',
          defaultMessage: 'Help Center links updated',
        }),
        target: 'hc-home',
        section: 'hc-home',
      })
    }
  }
  return { lines, adjustments: headerAdjustments(intl, before, after) }
}

/** The most areas the preview outlines for one change. */
export const MAX_FLASH_TARGETS = 3

/**
 * The parts of the preview to outline for a change, each once. None when
 * more than three would show: outlines everywhere point at nothing.
 */
export function flashTargets(summary: ChangeSummary): PreviewEditTarget[] {
  const targets = [...new Set(summary.lines.flatMap((line) => (line.target ? [line.target] : [])))]
  return targets.length > MAX_FLASH_TARGETS ? [] : targets
}
