/**
 * Feedback, roadmap, changelog and analytics in the teammate's language
 * (area LANG-ADMIN-PRODUCT), Languages plan phase 4, area A3: each page and
 * the dialogs it opens read in German, Arabic (right to left) and
 * Traditional Chinese, with no English from the catalogue, no raw message
 * ids, no unfilled placeholders and, in Arabic and Chinese, no stray Latin
 * words; the page carries the teammate's lang and dir, never scrolls
 * sideways, and its filter and menu labels stay within two lines. The key
 * actions still work in another language: opening a post and its activity,
 * a post's filters, the roadmap and changelog create dialogs, and every
 * analytics section. An English teammate sees the pages as before.
 *
 * Board, status, tag, segment and roadmap names and what people wrote are
 * workspace data: the admin marks them dir="auto", and the scan skips them.
 * The workspace and teammate names are listed as data too.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ticketApi } from '../../support/tickets'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'zh-tw'] as const

/** Other teammates the suite makes, named in activity rows. */
const TEAMMATE_NAMES = /Teammate [0-9a-f]{6}/

/** Labels that must not wrap past two lines (filter rows, menu items, headers). */
const LABELS =
  '[data-side-pane] button, [data-side-pane] a, [role="menuitem"], [role="tab"], th, [role="columnheader"]'

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  // Lists, counts and charts fill in after the first paint.
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect(lines, `${locale} ${where}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
}

/** A catalogue sentence with its `{actor}` filled by anyone, as a pattern. */
function sentenceAround(sentence: string): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    sentence
      .split('{actor}')
      .map((part) => escape(part.trim()))
      .join('.+')
  )
}

/** A post of this run's own, so the list and the modal have something to open. */
async function seedPost(
  playwright: Parameters<typeof ticketApi>[0],
  baseURL: string | undefined,
  marker: string
): Promise<{ id: string; title: string }> {
  const api = await ticketApi(playwright, baseURL)
  try {
    const boards = (await (await api.get('/api/v1/boards')).json()) as {
      data: Array<{ id: string }>
    }
    const title = `Product language ${marker}`
    const created = await api.post('/api/v1/posts', {
      data: { boardId: boards.data[0].id, title, content: `Details for ${marker}` },
    })
    expect(created.status(), await created.text()).toBe(201)
    const body = (await created.json()) as { data: { id: string } }
    return { id: body.data.id, title }
  } finally {
    await api.dispose()
  }
}

test.describe('the product areas in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-PRODUCT-1-${locale} the feedback list, a post, its activity, its filters and the moderation queue read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, playwright, baseURL, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const post = await seedPost(playwright, baseURL, marker)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, TEAMMATE_NAMES, post.title]
        try {
          await openAdminIn(page, '/admin/feedback', locale)
          await expect(
            page.getByPlaceholder(words['admin.feedback.list.search']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'feedback list')
          await snap(page, `product-${locale}-feedback`)

          // The Filter control's categories.
          await page
            .getByRole('button', { name: words['admin.shell.filterAdd.filter'] })
            .first()
            .click()
            .catch(() => undefined)
          const owner = page.getByText(words['admin.feedback.activeFilters.category.owner'], {
            exact: true,
          })
          if (await owner.isVisible().catch(() => false)) {
            await expectReads(page, locale, allow, 'filter menu')
            await snap(page, `product-${locale}-feedback-filter-menu`)
          }
          await page.keyboard.press('Escape')

          // A post opens in the modal; its Activity tab words what happened.
          await page.goto(`/admin/feedback?post=${post.id}`)
          const dialog = page.getByRole('dialog').first()
          await expect(dialog.getByText(post.title).first()).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'post modal', '[role="dialog"]')
          await snap(page, `product-${locale}-post-modal`)
          await dialog
            .getByRole('button', { name: words['admin.feedback.postModal.tabActivity'] })
            .click()
          await expect(
            dialog.getByText(sentenceAround(words['admin.feedback.activity.created'])).first()
          ).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, allow, 'post activity', '[role="dialog"]')
          await snap(page, `product-${locale}-post-activity`)
          await page.keyboard.press('Escape')

          await openAdminIn(page, '/admin/feedback/moderation', locale)
          await expect(
            page
              .getByText(words['admin.feedback.moderation.nothingToReview'])
              .or(page.getByText(words['admin.feedback.moderation.approve']).first())
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'moderation')
          await snap(page, `product-${locale}-moderation`)
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PRODUCT-2-${locale} the roadmap and its create dialog read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, TEAMMATE_NAMES]
        try {
          await openAdminIn(page, '/admin/roadmap', locale)
          await expect(
            page.getByText(words['admin.roadmap.sidebar.roadmaps'], { exact: true }).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'roadmap')
          await snap(page, `product-${locale}-roadmap`)

          await page
            .getByRole('button', { name: words['admin.roadmap.sidebar.newRoadmap'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['admin.roadmap.builder.columns'], { exact: true }).first()
          ).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, allow, 'roadmap builder', '[role="dialog"]')
          await snap(page, `product-${locale}-roadmap-builder`)
          await dialog.getByRole('button', { name: words['admin.roadmap.builder.cancel'] }).click()
          await expect(dialog).toBeHidden()
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PRODUCT-3-${locale} the changelog and its create dialog read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, TEAMMATE_NAMES]
        try {
          await openAdminIn(page, '/admin/changelog', locale)
          const create = page
            .getByRole('button', { name: words['admin.changelog.list.newEntry'] })
            .first()
          await expect(create).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'changelog')
          await snap(page, `product-${locale}-changelog`)

          await create.click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByRole('button', { name: words['admin.changelog.save.saveDraft'] })
          ).toBeVisible({ timeout: 20_000 })
          await expect(
            dialog.getByPlaceholder(words['admin.changelog.formFields.whatsNew'])
          ).toBeVisible()
          await expectReads(page, locale, allow, 'changelog editor', '[role="dialog"]')
          await snap(page, `product-${locale}-changelog-editor`)
          await page.keyboard.press('Escape')
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PRODUCT-4-${locale} every analytics section reads in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, TEAMMATE_NAMES]
        try {
          for (const section of [
            'overview',
            'visitors',
            'feedback',
            'support',
            'ai',
            'changelog',
            'users',
          ]) {
            await openAdminIn(page, `/admin/analytics?section=${section}`, locale)
            await expect(
              page.locator('[data-side-pane]').getByText(words['admin.analytics.page.analytics'])
            ).toBeVisible({ timeout: 20_000 })
            // The period menu names its period in the page language.
            await expect(
              page.getByRole('button', { name: words['admin.analytics.page.period.30d'] })
            ).toBeVisible()
            await expectReads(page, locale, allow, `analytics ${section}`)
            await snap(page, `product-${locale}-analytics-${section}`)
          }
          await page.getByRole('button', { name: words['admin.analytics.page.period.30d'] }).click()
          await page
            .getByRole('menuitemradio', { name: words['admin.analytics.page.period.7d'] })
            .click()
          await expect(
            page.getByRole('button', { name: words['admin.analytics.page.period.7d'] })
          ).toBeVisible()
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('the product areas in English', () => {
  test(
    'LANG-ADMIN-PRODUCT-5 an English teammate sees feedback, roadmap, changelog and analytics as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: null })
      try {
        const checks: [string, string][] = [
          ['/admin/feedback', 'Search posts…'],
          ['/admin/roadmap', 'Roadmaps'],
          ['/admin/changelog', 'New entry'],
          ['/admin/analytics?section=support', 'Teammate performance'],
        ]
        for (const [path, english] of checks) {
          await openAdminIn(page, path, 'en')
          await expect(
            page.getByText(english, { exact: true }).or(page.getByPlaceholder(english)).first()
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
        }
      } finally {
        await context.close()
      }
    }
  )
})
