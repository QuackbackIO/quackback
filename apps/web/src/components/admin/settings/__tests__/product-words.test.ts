/**
 * Settings > General words each module by its product id. Its English must
 * stay the server's PRODUCT_DEFINITIONS copy, so a module renamed on one side
 * cannot read differently on the other.
 */
import { describe, expect, it } from 'vitest'
import { PRODUCT_DEFINITIONS } from '@/lib/shared/types'
import { PRODUCT_WORDS } from '../product-words'

describe('module words on Settings > General', () => {
  it('cover every module, in the English the server uses', () => {
    expect(Object.keys(PRODUCT_WORDS).sort()).toEqual(PRODUCT_DEFINITIONS.map((p) => p.id).sort())
    for (const product of PRODUCT_DEFINITIONS) {
      expect(PRODUCT_WORDS[product.id].label.defaultMessage).toBe(product.label)
      expect(PRODUCT_WORDS[product.id].description.defaultMessage).toBe(product.description)
    }
  })
})
