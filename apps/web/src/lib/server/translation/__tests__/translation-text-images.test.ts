import { expect, it } from 'vitest'
import { restoreTranslationText } from '../translation-text'

it('restores an image carried through whole into a paragraph', () => {
  const image = { type: 'image', attrs: { src: 'https://cdn.example.com/a.png' } }
  const { contentJson } = restoreTranslationText('⟦N0⟧', {
    tokens: new Map(),
    nodes: new Map([['⟦N0⟧', image]]),
  })
  expect(contentJson.content).toEqual([{ type: 'paragraph', content: [image] }])
})
