/**
 * Automated accessibility checks for the smoke journeys: an axe scan of the
 * page a test already has open, compared with the accepted findings in
 * `e2e/a11y-baseline.json`. A finding that is not in the baseline fails the
 * test; a baseline entry the scan does not report is ignored, so fixing one
 * never breaks a run.
 *
 *   await expectNoNewA11yViolations(page, 'portal-home')
 *
 * A finding is one rule on one kind of element, written `<rule id> <target>`.
 * The target is the element's tag and identifying attributes rather than
 * axe's full selector (see `describeTarget`), because these pages show rows
 * other tests create and a positional selector differs between runs.
 *
 * To accept the current findings (after checking each is not a regression),
 * run the smoke specs with `A11Y_UPDATE_BASELINE=1 --workers=1`; the file is
 * rewritten with the findings added. Remove an entry by hand once it is fixed.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const here = dirname(fileURLToPath(import.meta.url))

/** The checked-in accepted findings, by surface. */
export const A11Y_BASELINE_FILE = resolve(here, '../a11y-baseline.json')

/** WCAG 2.x level A and AA: the rules with a pass/fail answer. */
const RULE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/** Added to the running test's timeout for each scan: a long page takes a while. */
const SCAN_BUDGET_MS = 30_000

type Baseline = Record<string, string[]>

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(A11Y_BASELINE_FILE, 'utf8')) as Baseline
}

/** The attributes that say what an element is, wherever it sits on the page. */
const STABLE_ATTRIBUTES = ['data-testid', 'role', 'type', 'name'] as const

/**
 * A stable name for the element a finding is about, from its opening tag:
 * the tag and the attributes that identify it, as `button[data-testid="x"]`.
 * Classes, ids, text and position are left out, because they change with the
 * rows other tests create and with unrelated styling.
 */
export function describeElement(html: string): string {
  const tag = /^<([a-zA-Z][\w-]*)/.exec(html.trim())?.[1]?.toLowerCase() ?? 'element'
  const opening = html.slice(0, html.indexOf('>') === -1 ? html.length : html.indexOf('>'))
  let out = tag
  for (const name of STABLE_ATTRIBUTES) {
    const value = new RegExp(`\\s${name}="([^"]*)"`).exec(opening)?.[1]
    if (value !== undefined) out += `[${name}="${value}"]`
  }
  return out
}

/**
 * A finding's target: the element's stable name, prefixed with `frame >> `
 * once for each iframe it sits inside (the widget on its host page).
 */
export function describeTarget(target: readonly unknown[], html: string): string {
  return `${'frame >> '.repeat(Math.max(0, target.length - 1))}${describeElement(html)}`
}

export interface A11yScanOptions {
  /** Keep only findings inside an iframe (the widget on its host page). */
  framesOnly?: boolean
}

/**
 * Wait for entrance animations and transitions to end in every frame, so the
 * colour contrast rule measures the colours a reader ends up seeing and not a
 * fade part-way through. Animations that repeat for ever are not waited for.
 */
async function settleAnimations(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    await frame
      .evaluate(async () => {
        const finite = document
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
        await Promise.race([
          Promise.allSettled(finite.map((a) => a.finished)),
          new Promise((done) => setTimeout(done, 3_000)),
        ])
      })
      // A frame that navigated away mid-wait has nothing left to settle.
      .catch(() => {})
  }
}

/** The findings on the page as sorted, de-duplicated `<rule id> <target>` lines. */
export async function scanA11y(page: Page, opts: A11yScanOptions = {}): Promise<string[]> {
  // The scan gets its own time, so it never eats into the journey's budget.
  test.info().setTimeout(test.info().timeout + SCAN_BUDGET_MS)
  await settleAnimations(page)
  const results = await new AxeBuilder({ page }).withTags(RULE_TAGS).analyze()
  const found = new Set<string>()
  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      if (opts.framesOnly && node.target.length < 2) continue
      found.add(`${violation.id} ${describeTarget(node.target, node.html)}`)
    }
  }
  return [...found].sort()
}

/**
 * Scan the page and fail on any finding the baseline does not list for
 * `surface`. Call it once the page shows what the journey is about, so the
 * scan sees the finished page.
 */
export async function expectNoNewA11yViolations(
  page: Page,
  surface: string,
  opts: A11yScanOptions = {}
): Promise<void> {
  const found = await scanA11y(page, opts)
  const baseline = readBaseline()
  const accepted = new Set(baseline[surface] ?? [])
  const fresh = found.filter((finding) => !accepted.has(finding))

  if (process.env.A11Y_UPDATE_BASELINE === '1') {
    if (fresh.length > 0) {
      baseline[surface] = [...accepted, ...fresh].sort()
      const ordered = Object.fromEntries(
        Object.keys(baseline)
          .sort()
          .map((key) => [key, baseline[key]])
      )
      writeFileSync(A11Y_BASELINE_FILE, `${JSON.stringify(ordered, null, 2)}\n`)
    }
    return
  }

  expect(
    fresh,
    `new accessibility findings on ${surface} (rule id, then element). Fix them, or see e2e/support/a11y.ts to accept them`
  ).toEqual([])
}
