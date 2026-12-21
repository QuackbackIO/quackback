import { describe, it, expect } from 'vitest'
import {
  createCategorySchema,
  updateCategorySchema,
  createArticleSchema,
  updateArticleSchema,
  upsertArticleTranslationSchema,
} from '../help-center'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '../../markdown-length'
import {
  helpCenterHeaderLinkUrl,
  updateHelpCenterConfigSchema,
  updateHelpCenterSeoSchema,
} from '../help-center-settings'

describe('how long an article may be', () => {
  const longest = 'a'.repeat(MAX_MARKDOWN_LENGTH)
  const article = { categoryId: 'category_1', title: 'Title' }
  const translation = { articleId: 'article_1', locale: 'de', title: 'Titel' }

  it('takes an article, an edit and a translation as long as the limit', () => {
    expect(createArticleSchema.safeParse({ ...article, content: longest }).success).toBe(true)
    expect(updateArticleSchema.safeParse({ id: 'article_1', content: longest }).success).toBe(true)
    expect(
      upsertArticleTranslationSchema.safeParse({ ...translation, content: longest }).success
    ).toBe(true)
  })

  it('refuses one character more, and says how long it may be', () => {
    const tooLong = `${longest}a`
    for (const parsed of [
      createArticleSchema.safeParse({ ...article, content: tooLong }),
      updateArticleSchema.safeParse({ id: 'article_1', content: tooLong }),
      upsertArticleTranslationSchema.safeParse({ ...translation, content: tooLong }),
    ]) {
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([MARKDOWN_TOO_LONG])
    }
    expect(MARKDOWN_TOO_LONG).toBe('Content must be 200,000 characters or fewer')
  })
})

describe('blank names on update', () => {
  it('refuses a whitespace-only article title', () => {
    expect(updateArticleSchema.safeParse({ id: 'article_1', title: '   ' }).success).toBe(false)
  })

  it('refuses a whitespace-only category name', () => {
    expect(updateCategorySchema.safeParse({ id: 'category_1', name: '   ' }).success).toBe(false)
  })

  it('keeps the trimmed title and name', () => {
    expect(updateArticleSchema.parse({ id: 'article_1', title: '  Refunds  ' }).title).toBe(
      'Refunds'
    )
    expect(updateCategorySchema.parse({ id: 'category_1', name: ' Billing ' }).name).toBe('Billing')
  })
})

describe('helpCenterHeaderLinkUrl', () => {
  it('accepts a root-relative path and an absolute http(s) URL', () => {
    expect(helpCenterHeaderLinkUrl.safeParse('/docs').success).toBe(true)
    expect(helpCenterHeaderLinkUrl.safeParse('https://example.com/docs').success).toBe(true)
  })

  it('refuses a protocol-relative URL, which leaves the site', () => {
    expect(helpCenterHeaderLinkUrl.safeParse('//example.com').success).toBe(false)
    expect(helpCenterHeaderLinkUrl.safeParse('/\\example.com').success).toBe(false)
  })
})

describe('updateHelpCenterConfigSchema', () => {
  it('should accept empty object (all optional)', () => {
    const result = updateHelpCenterConfigSchema.safeParse({})
    expect(result.success).toBe(true)
  })

  it('should ignore deprecated enabled (product flag is the write path)', () => {
    const result = updateHelpCenterConfigSchema.safeParse({ enabled: true })
    expect(result.success).toBe(true)
    expect(result.data).not.toHaveProperty('enabled')
  })

  it('should accept homepageTitle', () => {
    const result = updateHelpCenterConfigSchema.safeParse({ homepageTitle: 'Help Center' })
    expect(result.success).toBe(true)
  })

  it('should reject empty homepageTitle', () => {
    const result = updateHelpCenterConfigSchema.safeParse({ homepageTitle: '' })
    expect(result.success).toBe(false)
  })

  it('should reject homepageTitle over 200 chars', () => {
    const result = updateHelpCenterConfigSchema.safeParse({ homepageTitle: 'a'.repeat(201) })
    expect(result.success).toBe(false)
  })

  it('should accept homepageDescription', () => {
    const result = updateHelpCenterConfigSchema.safeParse({
      homepageDescription: 'Browse our docs',
    })
    expect(result.success).toBe(true)
  })

  it('should reject homepageDescription over 500 chars', () => {
    const result = updateHelpCenterConfigSchema.safeParse({
      homepageDescription: 'a'.repeat(501),
    })
    expect(result.success).toBe(false)
  })

  it('should accept all fields together', () => {
    const result = updateHelpCenterConfigSchema.safeParse({
      homepageTitle: 'Get Help',
      homepageDescription: 'Browse our docs',
    })
    expect(result.success).toBe(true)
  })
})

describe('updateHelpCenterSeoSchema', () => {
  it('should accept empty object (all optional)', () => {
    const result = updateHelpCenterSeoSchema.safeParse({})
    expect(result.success).toBe(true)
  })

  it('should accept metaDescription', () => {
    const result = updateHelpCenterSeoSchema.safeParse({ metaDescription: 'Help center for Acme' })
    expect(result.success).toBe(true)
  })

  it('should reject metaDescription over 500 chars', () => {
    const result = updateHelpCenterSeoSchema.safeParse({ metaDescription: 'a'.repeat(501) })
    expect(result.success).toBe(false)
  })

  it('should ignore deprecated sitemapEnabled (indexable is the write path)', () => {
    const result = updateHelpCenterSeoSchema.safeParse({ sitemapEnabled: false })
    expect(result.success).toBe(true)
    expect(result.data).not.toHaveProperty('sitemapEnabled')
  })

  it('should accept structuredDataEnabled boolean', () => {
    const result = updateHelpCenterSeoSchema.safeParse({ structuredDataEnabled: true })
    expect(result.success).toBe(true)
  })

  it('should accept all fields together', () => {
    const result = updateHelpCenterSeoSchema.safeParse({
      metaDescription: 'Our help center',
      structuredDataEnabled: false,
    })
    expect(result.success).toBe(true)
  })
})

describe('createCategorySchema (updated fields)', () => {
  it('should accept parentId', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
      parentId: 'hc_cat_123',
    })
    expect(result.success).toBe(true)
    expect(result.data?.parentId).toBe('hc_cat_123')
  })

  it('should accept parentId null', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
      parentId: null,
    })
    expect(result.success).toBe(true)
    expect(result.data?.parentId).toBeNull()
  })

  it('should accept icon', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
      icon: 'book',
    })
    expect(result.success).toBe(true)
    expect(result.data?.icon).toBe('book')
  })

  it('should accept icon null', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
      icon: null,
    })
    expect(result.success).toBe(true)
    expect(result.data?.icon).toBeNull()
  })

  it('should reject icon over 50 chars', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
      icon: 'a'.repeat(51),
    })
    expect(result.success).toBe(false)
  })

  it('should still work without new fields', () => {
    const result = createCategorySchema.safeParse({
      name: 'Getting Started',
    })
    expect(result.success).toBe(true)
  })
})

describe('updateCategorySchema (updated fields)', () => {
  it('should accept parentId', () => {
    const result = updateCategorySchema.safeParse({
      id: 'hc_cat_123',
      parentId: 'hc_cat_parent',
    })
    expect(result.success).toBe(true)
    expect(result.data?.parentId).toBe('hc_cat_parent')
  })

  it('should accept parentId null', () => {
    const result = updateCategorySchema.safeParse({
      id: 'hc_cat_123',
      parentId: null,
    })
    expect(result.success).toBe(true)
    expect(result.data?.parentId).toBeNull()
  })

  it('should accept icon', () => {
    const result = updateCategorySchema.safeParse({
      id: 'hc_cat_123',
      icon: 'star',
    })
    expect(result.success).toBe(true)
  })

  it('should accept icon null', () => {
    const result = updateCategorySchema.safeParse({
      id: 'hc_cat_123',
      icon: null,
    })
    expect(result.success).toBe(true)
    expect(result.data?.icon).toBeNull()
  })
})

describe('createArticleSchema (updated fields)', () => {
  it('should accept position', () => {
    const result = createArticleSchema.safeParse({
      categoryId: 'hc_cat_123',
      title: 'Test Article',
      content: 'Some content',
      position: 5,
    })
    expect(result.success).toBe(true)
    expect(result.data?.position).toBe(5)
  })

  it('should reject non-integer position', () => {
    const result = createArticleSchema.safeParse({
      categoryId: 'hc_cat_123',
      title: 'Test Article',
      content: 'Some content',
      position: 1.5,
    })
    expect(result.success).toBe(false)
  })

  it('should accept description', () => {
    const result = createArticleSchema.safeParse({
      categoryId: 'hc_cat_123',
      title: 'Test Article',
      content: 'Some content',
      description: 'A short summary',
    })
    expect(result.success).toBe(true)
    expect(result.data?.description).toBe('A short summary')
  })

  it('should reject description over 300 chars', () => {
    const result = createArticleSchema.safeParse({
      categoryId: 'hc_cat_123',
      title: 'Test Article',
      content: 'Some content',
      description: 'a'.repeat(301),
    })
    expect(result.success).toBe(false)
  })

  it('should still work without new fields', () => {
    const result = createArticleSchema.safeParse({
      categoryId: 'hc_cat_123',
      title: 'Test Article',
      content: 'Some content',
    })
    expect(result.success).toBe(true)
  })
})

describe('updateArticleSchema (updated fields)', () => {
  it('should accept position', () => {
    const result = updateArticleSchema.safeParse({
      id: 'hc_art_123',
      position: 3,
    })
    expect(result.success).toBe(true)
    expect(result.data?.position).toBe(3)
  })

  it('should accept description', () => {
    const result = updateArticleSchema.safeParse({
      id: 'hc_art_123',
      description: 'Updated summary',
    })
    expect(result.success).toBe(true)
    expect(result.data?.description).toBe('Updated summary')
  })

  it('should reject description over 300 chars', () => {
    const result = updateArticleSchema.safeParse({
      id: 'hc_art_123',
      description: 'a'.repeat(301),
    })
    expect(result.success).toBe(false)
  })
})
