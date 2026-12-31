import { expect, test } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'

test.describe('onboarding launch plan', () => {
  test('the Launch plan page shows the tabbed plan with its count and a replay', async ({
    page,
  }) => {
    await page.goto('/admin/getting-started')
    await expect(page).toHaveURL(/\/admin\/getting-started$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Launch plan' })).toBeVisible()
    await expect(page.getByRole('tab').first()).toHaveText(/^Workspace/)
    await expect(page.getByTestId('launch-plan-count')).toHaveText(/^\d+ of \d+ done/)
    await expect(page.getByRole('button', { name: 'Replay the tour' })).toBeVisible()
  })

  test('Home leads with the tabbed plan, one step open, while the plan is open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/admin')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).not.toContainText('@')
    const plan = page.getByTestId('launch-plan-card')
    if ((await plan.count()) === 0) {
      test.skip(true, 'The seeded workspace has already ended its launch plan')
      return
    }
    await expect(plan.getByRole('tab').first()).toHaveText(/^Workspace/)
    await expect(page.getByText('Try it yourself')).toHaveCount(0)
    await expect(
      plan.locator('[data-slot="launch-step-header"][aria-expanded="true"]')
    ).toHaveCount(1)
    // Tab labels never wrap at 1280px.
    const box = await plan.getByRole('tablist').boundingBox()
    expect(box?.height ?? 0).toBeLessThan(60)
  })

  test('Home keeps the Actions menu and it opens a create dialog', async ({ page }) => {
    await page.goto('/admin')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const actions = page.getByRole('button', { name: 'Actions' })
    await waitForHydration(actions)
    await actions.click()
    await expect(page.getByRole('menuitem', { name: 'New post' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'New changelog' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'New changelog' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('runs the opt-in tour with the keyboard and can replay it from Help', async ({ page }) => {
    await page.goto('/admin')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const help = page.getByRole('button', { name: 'Help', exact: true })
    await expect(help).toHaveAttribute('aria-haspopup', 'menu')
    await help.evaluate(async (element) => {
      await new Promise<void>((resolve) => {
        const ready = () => {
          if (Object.keys(element).some((key) => key.startsWith('__reactProps$'))) resolve()
          else requestAnimationFrame(ready)
        }
        ready()
      })
    })
    await help.focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('menuitem', { name: 'Replay the tour', exact: true }).focus()
    await page.keyboard.press('Enter')
    const coachmark = page.getByRole('dialog')
    await expect(coachmark).toContainText(/1 of \d/)
    await expect(coachmark).not.toContainText('Your products.')
    const total = Number(/1 of (\d)/.exec((await coachmark.textContent()) ?? '')![1])
    expect(total).toBeLessThanOrEqual(6)
    for (let step = 1; step <= total; step++) {
      await expect(coachmark).toContainText(`${step} of ${total}`)
      await expect(coachmark).toBeFocused()
      await page.keyboard.press('ArrowRight')
    }
    const end = page.getByRole('dialog', { name: "That's the tour" })
    await expect(end).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/?$/)
    await end.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.goto('/admin')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByText('New here? Take the 60-second tour')).toHaveCount(0)
  })
})
