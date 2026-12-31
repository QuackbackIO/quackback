import { describe, expect, it } from 'vitest'
import { previewThemes, resolvePreviewTheme } from '../preview-theme'

describe('previewThemes', () => {
  it('offers both themes when visitors choose their own', () => {
    expect(previewThemes('user')).toEqual(['light', 'dark'])
    expect(previewThemes(undefined)).toEqual(['light', 'dark'])
  })

  it('offers only light for a light only theme', () => {
    expect(previewThemes('light')).toEqual(['light'])
  })

  it('offers only dark for a dark only theme', () => {
    expect(previewThemes('dark')).toEqual(['dark'])
  })
})

describe('resolvePreviewTheme', () => {
  it('keeps the requested theme when the theme has both', () => {
    expect(resolvePreviewTheme('dark', 'user')).toBe('dark')
    expect(resolvePreviewTheme('light', undefined)).toBe('light')
  })

  it('shows light for a light only theme, even when dark is requested', () => {
    expect(resolvePreviewTheme('dark', 'light')).toBe('light')
    expect(resolvePreviewTheme('light', 'light')).toBe('light')
  })

  it('shows dark for a dark only theme, even when light is requested', () => {
    expect(resolvePreviewTheme('light', 'dark')).toBe('dark')
  })
})
