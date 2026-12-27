// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { maskReplayAttribute, replayAttributeMask } from '../replay-mask'

function link(rel: string): Element {
  const element = document.createElement('link')
  element.setAttribute('rel', rel)
  return element
}

describe('maskReplayAttribute', () => {
  it.each([
    'aria-label',
    'ARIA-LABEL',
    'title',
    'alt',
    'placeholder',
    'value',
    'content',
    'src',
    'srcset',
    'srcdoc',
    'rr_src',
    'rr_dataURL',
    'data-display-name',
    'data-nobody-has-listed',
  ])('empties %s, which can repeat what the page says', (name) => {
    expect(maskReplayAttribute(name, 'Ada Lovelace')).toBe('')
  })

  it.each(['class', 'style', '_cssText', 'viewBox', 'd', 'data-slot', 'data-state', 'rr_width'])(
    'keeps %s, which draws the page',
    (name) => {
      expect(maskReplayAttribute(name, 'x')).toBe('x')
    }
  )

  it('keeps yes and no, whatever the attribute', () => {
    expect(maskReplayAttribute('aria-expanded', 'true')).toBe('true')
    expect(maskReplayAttribute('data-anything', 'false')).toBe('false')
  })

  it('leaves what a field holds to the recorder only when the operator shows inputs', () => {
    expect(replayAttributeMask({ inputs: true })('value', 'Ada')).toBe('')
    const shown = replayAttributeMask({ inputs: false })
    for (const field of ['input', 'textarea', 'select', 'option']) {
      expect(shown('value', 'Ada', document.createElement(field))).toBe('Ada')
    }
    expect(shown('value', 'Ada', document.createElement('button'))).toBe('')
    expect(shown('value', 'Ada')).toBe('')
    expect(shown('aria-label', 'Ada', document.createElement('input'))).toBe('')
  })

  it('keeps an address only on a style sheet', () => {
    const page = '/admin/users/ada'
    expect(maskReplayAttribute('href', '/app.css', link('stylesheet'))).toBe('/app.css')
    expect(maskReplayAttribute('href', page, link('canonical'))).toBe('')
    expect(maskReplayAttribute('href', page, document.createElement('a'))).toBe('')
    expect(maskReplayAttribute('href', page)).toBe('')
  })
})
