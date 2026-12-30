/**
 * From a support lead adding an address to the From header received by the
 * customer. The isolated job is required because the template routes all new
 * inbound email, including mail from other journeys running alongside it.
 */
import { waitForHydration } from '../../utils/helpers'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  ISOLATED,
  ISOLATED_SKIP,
  deleteWorkflow,
  messagesOf,
  openInboxThread,
  replyInInbox,
  runsFor,
  waitForRun,
} from '../../support/automation'
import { getMailHeaders } from '../../support/mailpit'
import { waitForEventHandled } from '../../support/bells'
import { waitForWorkflowDispatch } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'
import {
  conversationReplyAddress,
  sendInboundEmail,
  supportInboxAddress,
} from '../../support/inbound-email'
import {
  conversationForMessage,
  conversationTypeId,
  header,
  mailsMatching,
  rawMime,
  sendRawMime,
  waitForMailMatching,
} from '../../support/email-journeys'

test(
  'Route forwarded email by its original address and keep the sender on replies',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, request, marker, customerEmail }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(100_000)
    const sql = supportDb()
    const admin = await asPerson('admin')
    const docs = 'docs-' + marker + '@folio.example'
    const studio = 'studio-' + marker + '@folio.example'
    const team = await createTeam(marker)
    const teamId = toUuid(team.id as `team_${string}`)
    const [fallback] = await sql<
      { id: string; name: string }[]
    >`SELECT id, name FROM teams WHERE is_default AND deleted_at IS NULL`
    const email = '/admin/settings/channels/email'
    const button = (name: string) => admin.getByRole('button', { name, exact: true })
    const choose = async (name: string, value: string) => {
      await admin.getByRole('combobox', { name, exact: true }).click()
      await admin.getByRole('option', { name: value, exact: true }).click()
    }
    let workflowId: string | undefined
    try {
      await admin.goto(email)
      await expect(admin.getByText('Support inbox', { exact: true }).first()).toBeVisible()
      const destination = await button('Copy forwarding destination')
        .locator('..')
        .locator('span[dir=ltr]')
        .innerText()
      const input = admin.getByLabel('Forwarding address', { exact: true })
      for (const address of [docs, studio]) {
        await waitForHydration(input.or(button('Add address')).first())
        if (!(await input.isVisible())) await button('Add address').click()
        await input.fill(address)
        await expect(button('Save')).toBeEnabled()
        await button('Save').click()
        await expect(admin.getByText(address, { exact: true }).first()).toBeVisible()
      }
      // Exercise the multi-address menu without changing a different row.
      await button('Actions for ' + studio).click()
      await admin.getByRole('menuitem', { name: 'Edit', exact: true }).click()
      await expect(input).toHaveValue(studio)
      await button('Cancel').click()
      await admin.goto('/admin/settings/workflows')
      await waitForHydration(button('New workflow'))
      await button('New workflow').click()
      await admin.getByRole('menuitem', { name: 'Create from template' }).click()
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: /^Route by email address/ })
        .click()
      await button('Create draft').click()
      await expect(admin).toHaveURL(/\/workflows\/workflow_[a-z0-9]+$/)
      workflowId = admin.url().split('/').pop()!
      await admin.getByRole('button', { name: /^If Choose an address/ }).click()
      await choose('Received at', studio)
      await choose('Assign to team', team.name)
      await admin.getByRole('button', { name: /^Otherwise Choose a team/ }).click()
      await choose('Assign to team', fallback.name)
      // Only the headers are known until the tester explicitly simulates forwarding.
      await button('Test').click()
      const to = admin.getByLabel('To', { exact: true })
      const cc = admin.getByLabel('Cc', { exact: true })
      const receipt = admin.locator('.wf-receipt')
      await to.fill('nobody@outside.example')
      await button('Run test').click()
      await expect(receipt.getByText('No matching address')).toBeVisible()
      await expect(receipt.getByRole('listitem')).toHaveCount(0)
      await expect(admin.locator('[data-hit=true]')).toHaveCount(0)
      await button('Test if forwarded to ' + destination).click()
      await expect(receipt.getByText('Forwarding preview')).toBeVisible()
      await expect(to).toHaveValue('nobody@outside.example')
      await expect(receipt).toContainText('Otherwise')
      await button('Run again').click()
      await expect(receipt).toContainText('If forwarded to ' + destination)
      await cc.fill(studio)
      await expect(receipt).toBeHidden()
      await button('Run test').click()
      await expect(receipt).toContainText(studio + ' (Cc)')
      await expect(receipt).toContainText(team.name)
      await to.fill(docs)
      await button('Run test').click()
      await expect(receipt).toContainText(docs + ' (To)')
      await expect(receipt).toContainText('Otherwise')
      await button('Test').click()

      const workflowName = await admin.locator('.wf-name input').inputValue()
      await button('Set live').click()
      const confirmation = admin.getByRole('alertdialog')
      await expect(confirmation.getByText(workflowName, { exact: true })).toBeVisible()
      await expect(confirmation).toContainText('New conversation · Email')
      await expect(confirmation).not.toContainText(studio)
      await confirmation.getByRole('button', { name: 'Set live', exact: true }).click()
      await expect(button('Pause')).toBeVisible()

      // A lead may know the address but not the name of the rule another teammate created.
      await admin.goto('/admin/settings/workflows')
      const search = admin.getByRole('textbox', { name: 'Search workflows…' })
      await waitForHydration(search)
      const rule = admin.locator(`[data-workflow-row="${workflowId}"]`)
      await search.fill(studio.toUpperCase())
      await expect(rule.getByText(studio, { exact: true })).toBeVisible()
      await search.fill(docs)
      await expect(rule).toHaveCount(0)

      await admin.goto(email)
      const link = admin.getByRole('link', { name: /Used in Route by email address.*Live/ })
      await expect(link).toHaveAttribute('href', '/admin/settings/workflows/' + workflowId)
      await expect(
        admin.getByText(docs, { exact: true }).locator('..').getByRole('link')
      ).toHaveCount(0)

      await admin.setViewportSize({ width: 320, height: 740 })
      await waitForHydration(button('Actions for ' + studio))
      await button('Actions for ' + studio).click()
      await admin.getByRole('menuitem', { name: 'Remove', exact: true }).click()
      const confirm = admin.locator('[role=alertdialog],[role=dialog]').filter({ hasText: studio })
      await expect(confirm).toContainText('Route by email address')
      await expect(confirm).toContainText('(Live)')
      expect(await confirm.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await confirm.getByRole('button', { name: 'Cancel' }).click()
      await expect(link).toBeVisible()

      const messageId = '<' + marker + '@customers.example>'
      const subject = 'Sharing photos ' + marker
      const headers = {
        'Authentication-Results': 'mx.inbound.test; dmarc=pass header.from=customers.example',
        Cc: docs,
      }
      const raw = rawMime({
        from: customerEmail,
        to: '"Studio, support" <' + studio + '>',
        subject,
        text: 'How do I share an album?',
        headers,
        messageId,
      })
      const delivered = await sendRawMime(request, raw, { envelopeTo: supportInboxAddress() })
      expect(await delivered.json()).toEqual({ status: 'ingested' })
      const row = await conversationForMessage(messageId)
      const id = conversationTypeId(row.id)
      const assignment = async () =>
        (
          await sql`SELECT inbound_address, assigned_team_id, thread_sender_address FROM conversations WHERE id = ${row.id}`
        )[0]
      await expect
        .poll(assignment, { timeout: 25_000 })
        .toMatchObject({ inbound_address: studio, assigned_team_id: teamId })

      await admin.setViewportSize({ width: 1728, height: 1040 })
      await openInboxThread(admin, id)
      await expect(admin.getByText('Received at', { exact: true })).toBeVisible()
      await expect(admin.getByTitle(studio, { exact: true })).toBeVisible()
      // The receiving identity follows the thread across team transfers.
      await button('Team · ' + team.name).click()
      await admin.getByRole('menuitem', { name: fallback.name, exact: true }).click()
      await expect(button('Team · ' + fallback.name)).toBeVisible()
      await expect(admin.getByTitle(studio, { exact: true })).toBeVisible()
      const text = 'Open your album and select Share. ' + marker
      await replyInInbox(admin, id, text)
      const reply = await waitForMailMatching({ to: customerEmail, body: text })
      expect(reply.From.Address).toBe(studio)
      const firstHeaders = await getMailHeaders(reply.ID)
      expect(header(firstHeaders, 'Reply-To')).toBe(conversationReplyAddress(id))
      expect(header(firstHeaders, 'In-Reply-To')).toBe(messageId)
      const firstId = header(firstHeaders, 'Message-ID')
      expect(firstId).toBeTruthy()
      const responseId = '<reply-' + marker + '@customers.example>'
      const question = `Can I share it again? ${marker}`
      const inbound = await sendInboundEmail(request, {
        messageId: responseId,
        from: customerEmail,
        to: header(firstHeaders, 'Reply-To')!,
        inReplyTo: firstId,
        cc: [docs],
        subject: 'Re: ' + subject,
        text: question,
      })
      expect(inbound.ok()).toBe(true)
      expect((await conversationForMessage(responseId)).id).toBe(row.id)
      await waitForWorkflowDispatch(question, 'message.created')
      const transferred = await assignment()
      expect(transferred).toMatchObject({ inbound_address: studio, assigned_team_id: fallback.id })

      const followUp = `Yes, select Share again. ${marker}`
      await replyInInbox(admin, id, followUp)
      await expect(
        admin.locator('[data-message-id]').getByText(question, { exact: true })
      ).toBeVisible()
      const second = await waitForMailMatching({ to: customerEmail, body: followUp })
      expect(second.From.Address).toBe(studio)
      expect(header(await getMailHeaders(second.ID), 'In-Reply-To')).toBe(responseId)
      expect((await messagesOf(id)).filter((m) => !m.is_internal).map((m) => m.content)).toEqual([
        'How do I share an album?',
        text,
        question,
        followUp,
      ])

      // Redeliver this email's original dispatch after a teammate moved the thread.
      // Keep the queue payload intact so the real worker sees its saved progress.
      const run = await waitForRun(id, workflowId, 'done')
      const requeued = await sql`UPDATE job_queue
        SET status = 'pending', run_at = now(), finished_at = NULL
        WHERE queue = 'workflow-dispatch' AND status = 'succeeded' AND attempts = 1
          AND payload->'event'->>'type' = 'conversation.created'
          AND payload->'event'->'data'->>'routeAfterWorkflows' = 'true'
          AND payload->'event'->'data'->'conversation'->>'id' = ${id}
        RETURNING job_id`
      expect(requeued).toHaveLength(1)
      const [dispatch] = requeued
      await expect
        .poll(
          async () => {
            const [job] =
              await sql`SELECT status, attempts FROM job_queue WHERE job_id = ${dispatch.job_id}`
            return job
          },
          { timeout: 25_000 }
        )
        .toMatchObject({ status: 'succeeded', attempts: 2 })
      expect(await runsFor(id, workflowId)).toMatchObject([{ id: run.id, state: 'done' }])
      expect(await assignment()).toEqual(transferred)
      await admin.reload()
      await expect(button('Team · ' + fallback.name)).toBeVisible()
      await expect(admin.getByTitle(studio, { exact: true })).toBeVisible()
      await waitForEventHandled(followUp, { type: 'message.created' })
      // Each reply went out once. An automatic receipt may be on in this workspace.
      const sent = await mailsMatching({ to: customerEmail, subject })
      const latest = sent.filter((mail) => mail.Text.includes(followUp))
      const earlier = sent.filter(
        (mail) => mail.Text.includes(text) && !mail.Text.includes(followUp)
      )
      expect([earlier.length, latest.length]).toEqual([1, 1])

      // This address has no branch. Otherwise picks the team, while the
      // address the customer wrote to still determines who replies.
      const other = `docs-${marker}@customers.example`
      const otherId = `<docs-${marker}@customers.example>`
      const otherSubject = `Sharing notes ${marker}`
      const unmatched = rawMime({
        from: other,
        to: docs,
        subject: otherSubject,
        messageId: otherId,
        text: 'How do I share a note?',
        headers: { 'Authentication-Results': headers['Authentication-Results'] },
      })
      const delivery = await sendRawMime(request, unmatched, { envelopeTo: supportInboxAddress() })
      expect(await delivery.json()).toEqual({ status: 'ingested' })
      const otherThread = conversationTypeId((await conversationForMessage(otherId)).id)
      await waitForWorkflowDispatch(otherThread, 'conversation.created')
      expect(await runsFor(otherThread, workflowId)).toMatchObject([{ state: 'done' }])
      await openInboxThread(admin, otherThread)
      await expect(button('Team · ' + fallback.name)).toBeVisible()
      await expect(admin.getByTitle(docs, { exact: true })).toBeVisible()
      const answer = `Select Share in the note. ${marker}`
      await replyInInbox(admin, otherThread, answer)
      const mail = await waitForMailMatching({ to: other, body: answer })
      expect(mail.From.Address).toBe(docs)
      expect(header(await getMailHeaders(mail.ID), 'In-Reply-To')).toBe(otherId)
      await waitForEventHandled(answer, { type: 'message.created' })
      expect(await mailsMatching({ to: other, subject: otherSubject, body: answer })).toHaveLength(
        1
      )
    } finally {
      if (workflowId) deleteWorkflow(workflowId)
      // Only the two marker-scoped addresses and team created by this test.
      await sql`DELETE FROM email_inbound_addresses WHERE address IN (${docs},${studio})`
      await sql`UPDATE channel_accounts SET config = config - 'forwardingTarget'
        WHERE role='inbound' AND config->>'forwardingTarget' IN (${docs},${studio})`
      await sql`UPDATE teams SET deleted_at = now() WHERE id = ${teamId}`
    }
  }
)
