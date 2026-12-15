/**
 * Scheduled changelog entries: visible at their time (read-time), announced
 * once by the delayed `changelog-publish--<id>` job, and the job's fate when
 * the entry is published now, unpublished, rescheduled or deleted.
 *
 * Journeys: CHG-A-05, CHG-A-07, CHG-A-08, CHG-A-09, CHG-A-10, CHG-A-11.
 *
 * Time is never waited for: a test backdates its own entry and its own job
 * row, then runs the `changelog-publish` sweep at the wall clock (which
 * promotes only jobs already due), and the `changelog-notify` reconciler.
 */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid, toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import { bellsFor } from '../../support/bells'
import { waitForMail } from '../../support/mailpit'
import { callServerFn, personApi } from '../../support/server-fns'
import { runSweep } from '../../support/sweeps'
import { waitForHydration } from '../../utils/helpers'
import {
  announcementEvents,
  announcementsTo,
  changelogSubscriber,
  createEntry,
  entryRow,
  makeJobDue,
  publishJob,
  retireChangelog,
  trackEntry,
  updateEntry,
  waitForAnnouncementHandled,
} from '../../product/changelog'

test.afterEach(async () => {
  await retireChangelog()
})

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()

/** Move the entry's publish time into the past (as if its time came). */
async function timeComes(entryId: string): Promise<void> {
  await supportDb()`UPDATE changelog_entries SET published_at = now() - interval '1 minute'
    WHERE id = ${toUuid(entryId as `changelog_${string}`)}`
}

/** Run the entry's job if pending, then the reconciler. */
async function runDue(request: APIRequestContext, entryId: string): Promise<void> {
  await makeJobDue(entryId)
  await runSweep(request, 'changelog-publish')
  await runSweep(request, 'changelog-notify')
}

// Promotion alone leaves a job pending. Wait for its worker to finish.
async function waitForPublishJob(entryId: string): Promise<void> {
  const ran = await pollFor(
    `changelog-publish--${entryId} to finish`,
    async () => {
      const [row] = await supportDb()`SELECT status FROM job_queue
          WHERE dedupe_key = ${`changelog-publish--${entryId}`}
            AND status IN ('succeeded', 'failed')`
      return row ?? null
    },
    { timeoutMs: 20_000 }
  )
  expect(ran.status).toBe('succeeded')
}

async function publicIds(request: APIRequestContext): Promise<string[]> {
  const res = await request.get('/changelog/feed')
  return [...(await res.text()).matchAll(/\/changelog\/(changelog_[a-z0-9]+)/g)].map((m) => m[1])
}

test(
  'CHG-A-05 scheduling an entry in the editor: Scheduled row, delayed job, nothing public',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const admin = await asPerson('admin')
    await admin.goto('/admin/changelog')
    const newEntry = admin.getByRole('button', { name: /new entry/i })
    await waitForHydration(newEntry)
    await newEntry.click()
    const dialog = admin.getByRole('dialog', { name: 'Create changelog entry' })
    const title = `${marker} scheduled`
    await dialog.getByPlaceholder("What's new?").fill(title)
    await dialog.locator('[contenteditable="true"]').fill(`${marker} scheduled body`)
    await dialog.getByRole('button', { name: 'Draft', exact: true }).click()
    await admin.getByRole('button', { name: 'Scheduled', exact: true }).click()
    await dialog.getByRole('button', { name: 'Schedule', exact: true }).click()
    await expect(dialog).toBeHidden()

    const [row] =
      await supportDb()`SELECT id, published_at FROM changelog_entries WHERE title = ${title}`
    const id = fromUuid('changelog', row.id as string)
    trackEntry(id)
    expect((row.published_at as Date).getTime()).toBeGreaterThan(Date.now())
    const job = await publishJob(id)
    expect(job).not.toBeNull()
    // run_at is now + delay, so it lands within a moment of the publish time.
    expect(
      Math.abs((job.run_at as Date).getTime() - (row.published_at as Date).getTime())
    ).toBeLessThan(2_000)

    const item = admin.getByRole('button', { name: new RegExp(title) }).or(admin.getByText(title))
    await expect(item.first()).toBeVisible()
    await expect(admin.getByText('Scheduled', { exact: true }).first()).toBeVisible()
    await expect(admin.getByText(/Scheduled for/).first()).toBeVisible()
    expect(await publicIds(request)).not.toContain(id)
  }
)

test(
  'CHG-A-07 a quiet entry stays quiet when recovery runs before the scheduled job',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    const entry = await createEntry(admin, {
      title: `${marker} quiet recovery`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
      notify: false,
    })
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()

    // Leave the delayed job in the future until recovery has claimed the live entry.
    await timeComes(entry.id)
    await runSweep(request, 'changelog-notify')
    expect((await entryRow(entry.id)).notified_at).not.toBeNull()
    await runDue(request, entry.id)
    await waitForPublishJob(entry.id)

    expect(await publicIds(request)).toContain(entry.id)
    expect(await announcementEvents(entry.id)).toBe(0)
    expect(await announcementsTo(sub.email, entry.title)).toHaveLength(0)
    expect(await bellsFor(sub.principalId, entry.id)).toHaveLength(0)
    await admin.dispose()
  }
)

test(
  'CHG-A-07 an edit overrides a stale job in both directions, only before publication',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    for (const notify of [false, true]) {
      const entry = await createEntry(admin, {
        title: `${marker} changed to ${notify}`,
        state: { type: 'scheduled', publishAt: hoursFromNow(1) },
        notify: !notify,
      })
      await expect.poll(() => publishJob(entry.id)).not.toBeNull()
      // Only change the choice. The original job still carries the opposite flag.
      expect((await updateEntry(admin, entry.id, { notify })).ok).toBe(true)
      await timeComes(entry.id)
      await makeJobDue(entry.id)
      await runSweep(request, 'changelog-publish')
      await waitForPublishJob(entry.id)
      expect((await entryRow(entry.id)).notified_at).not.toBeNull()

      // A stale editor saving after publication cannot rewrite the decision.
      expect((await updateEntry(admin, entry.id, { notify: !notify })).ok).toBe(true)
      expect((await entryRow(entry.id)).notify_on_publish).toBe(notify)
      await runSweep(request, 'changelog-notify')
      if (notify) {
        await waitForMail({ to: sub.email, subject: entry.title })
        await waitForAnnouncementHandled(entry.id)
      }
      expect(await announcementEvents(entry.id)).toBe(Number(notify))
      expect(await announcementsTo(sub.email, entry.title)).toHaveLength(Number(notify))
      expect(await bellsFor(sub.principalId, entry.id)).toHaveLength(Number(notify))
    }
    await admin.dispose()
  }
)

test(
  'CHG-A-07 an unknown legacy choice stays on hold until an editor decides',
  { tag: '@core' },
  async ({ asPerson, playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const entry = await createEntry(admin, {
      title: `${marker} unknown`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
    })
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()
    await supportDb()`UPDATE changelog_entries SET notify_on_publish = NULL
      WHERE id = ${toUuid(entry.id as `changelog_${string}`)}`
    await timeComes(entry.id)
    await runDue(request, entry.id)
    await waitForPublishJob(entry.id)
    expect(await publicIds(request)).toContain(entry.id)
    expect((await entryRow(entry.id)).notified_at).toBeNull()
    expect(await announcementEvents(entry.id)).toBe(0)

    const page = await asPerson('admin')
    await page.goto(`/admin/changelog?entry=${entry.id}`)
    const group = page.getByRole('radiogroup', { name: 'Notifications on hold' })
    await expect(group).toBeVisible()
    await expect(group.getByRole('radio', { checked: true })).toHaveCount(0)
    await group.getByRole('radio', { name: "Don't notify" }).click()
    await page.getByRole('button', { name: 'Update and publish', exact: true }).click()
    await expect(group).toBeHidden()
    // Other quiet entries may already be on the page. Wait for this entry's
    // decision and its asynchronous claim before exercising recovery.
    await expect.poll(async () => (await entryRow(entry.id)).notified_at).not.toBeNull()
    await page.reload()
    const row = page.locator('div.group').filter({ hasText: entry.title })
    await expect(row.getByText('Published quietly')).toBeVisible()
    await runSweep(request, 'changelog-notify')
    expect((await entryRow(entry.id)).notify_on_publish).toBe(false)
    expect((await entryRow(entry.id)).notified_at).not.toBeNull()
    expect(await announcementEvents(entry.id)).toBe(0)
    await admin.dispose()
  }
)

test(
  'CHG-A-07 a scheduled entry goes live at its time and is announced exactly once',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    const entry = await createEntry(admin, {
      title: `${marker} at its time`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
    })
    // The delayed job is queued just after the save returns.
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()
    expect(await publicIds(request)).not.toContain(entry.id)

    await timeComes(entry.id)
    // Visibility is read-time: public before any job runs.
    expect(await publicIds(request)).toContain(entry.id)
    await runDue(request, entry.id)
    await waitForMail({ to: sub.email, subject: entry.title })
    await waitForAnnouncementHandled(entry.id)
    // A second pass (job and reconciler) announces nothing more.
    await runDue(request, entry.id)
    expect(await announcementEvents(entry.id)).toBe(1)
    expect(await announcementsTo(sub.email, entry.title)).toHaveLength(1)
    await admin.dispose()
  }
)

test(
  'CHG-A-08 publishing a scheduled entry now cancels its job and announces once',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    const entry = await createEntry(admin, {
      title: `${marker} now instead`,
      state: { type: 'scheduled', publishAt: hoursFromNow(2) },
    })
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()
    expect((await updateEntry(admin, entry.id, { publishState: { type: 'published' } })).ok).toBe(
      true
    )
    await expect.poll(() => publishJob(entry.id)).toBeNull()
    const row = await entryRow(entry.id)
    expect((row.published_at as Date).getTime()).toBeLessThanOrEqual(Date.now())
    await waitForMail({ to: sub.email, subject: entry.title })
    await waitForAnnouncementHandled(entry.id)

    await runDue(request, entry.id)
    expect(await announcementEvents(entry.id)).toBe(1)
    expect(await announcementsTo(sub.email, entry.title)).toHaveLength(1)
    await admin.dispose()
  }
)

test(
  'CHG-A-09 moving a scheduled entry back to draft cancels its job and sends nothing',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    const entry = await createEntry(admin, {
      title: `${marker} back to draft`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
    })
    // The delayed job is queued just after the save returns.
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()
    expect((await updateEntry(admin, entry.id, { publishState: { type: 'draft' } })).ok).toBe(true)
    await expect.poll(() => publishJob(entry.id)).toBeNull()
    await runDue(request, entry.id)

    // Control: another entry is announced, so the queue ran past this point.
    const control = await createEntry(admin, { title: `${marker} control`, state: 'published' })
    await waitForMail({ to: sub.email, subject: control.title })
    await waitForAnnouncementHandled(control.id)
    const row = await entryRow(entry.id)
    expect(row).toMatchObject({ published_at: null, notified_at: null })
    expect(await announcementEvents(entry.id)).toBe(0)
    expect(await announcementsTo(sub.email, entry.title)).toHaveLength(0)
    await admin.dispose()
  }
)

test(
  'CHG-A-10 rescheduling replaces the delayed job with one at the new time',
  { tag: '@nightly' },
  async ({ playwright, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const entry = await createEntry(admin, {
      title: `${marker} rescheduled`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
      notify: false,
    })
    const later = hoursFromNow(2)
    expect(
      (
        await updateEntry(admin, entry.id, {
          publishState: { type: 'scheduled', publishAt: later },
        })
      ).ok
    ).toBe(true)
    // The job now runs at the new time (now + delay, within a moment of it).
    await expect
      .poll(async () => {
        const job = await publishJob(entry.id)
        return job
          ? Math.abs((job.run_at as Date).getTime() - new Date(later).getTime()) < 2_000
          : false
      })
      .toBe(true)
    const [{ n }] = await supportDb()`SELECT count(*)::int AS n FROM job_queue
      WHERE dedupe_key = ${`changelog-publish--${entry.id}`} AND status = 'pending'`
    expect(n).toBe(1)
    expect((await entryRow(entry.id)).notify_on_publish).toBe(false)
    await admin.dispose()
  }
)

test(
  'CHG-A-11 a deleted scheduled entry is never announced, even when its job runs',
  { tag: '@nightly' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const sub = await changelogSubscriber(marker)
    const entry = await createEntry(admin, {
      title: `${marker} deleted before`,
      state: { type: 'scheduled', publishAt: hoursFromNow(1) },
    })
    await expect.poll(() => publishJob(entry.id)).not.toBeNull()
    expect((await callServerFn(admin, 'deleteChangelogFn', { id: entry.id })).ok).toBe(true)
    await timeComes(entry.id)
    await runDue(request, entry.id)
    await waitForPublishJob(entry.id)

    const control = await createEntry(admin, { title: `${marker} control`, state: 'published' })
    await waitForMail({ to: sub.email, subject: control.title })
    await waitForAnnouncementHandled(control.id)
    expect((await entryRow(entry.id)).notified_at).toBeNull()
    expect(await announcementEvents(entry.id)).toBe(0)
    expect(await announcementsTo(sub.email, entry.title)).toHaveLength(0)
    expect(await publicIds(request)).not.toContain(entry.id)
    await admin.dispose()
  }
)
