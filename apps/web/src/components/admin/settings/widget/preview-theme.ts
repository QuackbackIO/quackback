import type { ThemeMode } from '@/lib/shared/theme/types'

export type PreviewTheme = 'light' | 'dark'

const BOTH: readonly PreviewTheme[] = ['light', 'dark']
const LIGHT_ONLY: readonly PreviewTheme[] = ['light']
const DARK_ONLY: readonly PreviewTheme[] = ['dark']

/**
 * The themes the widget preview can show for a theme mode. A theme with one
 * mode ships that mode's colours alone, so its visitors never see the other
 * one and neither does the preview.
 */
export function previewThemes(themeMode: ThemeMode | undefined): readonly PreviewTheme[] {
  if (themeMode === 'light') return LIGHT_ONLY
  if (themeMode === 'dark') return DARK_ONLY
  return BOTH
}

/** The requested preview theme when the theme mode has it, else the one it has. */
export function resolvePreviewTheme(
  requested: PreviewTheme,
  themeMode: ThemeMode | undefined
): PreviewTheme {
  const allowed = previewThemes(themeMode)
  return allowed.includes(requested) ? requested : allowed[0]
}
