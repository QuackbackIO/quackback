/**
 * A changed rating keeps the AI agent's record in step: the involvement's
 * outcome follows the same rule as a first rating (4 or 5 confirms a
 * resolution the agent answered; lower does not), and the rating mirrored
 * onto the involvement is the one on file, whatever order the calls land in.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type AssistantInvolvementId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  events,
  principal,
  eq,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  finalizeStaleAssistantInvolvements,
  hasUnansweredAssistantReply,
  confirmResolutionFromCsat,
  reconcileResolutionAfterCsatChange,
} from '../assistant.involvement'
import { attributeCsatIfLastHandler } from '../assistant.orchestrator'
import { postEmbedDoc, ticketEmbedDoc } from '../../conversation/conversation.cards'
import { captureSurvey, readSurvey } from '../assistant.survey'
import { ensureAssistantPrincipal } from '../assistant.principal'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function seedConversation(csatRating: number | null = null): Promise<ConversationId> {
  const [visitor] = await testDb
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor!.id, channel: 'messenger', status: 'closed', csatRating })
    .returning()
  return conversation!.id
}

async function seedInvolvement(conversationId: ConversationId) {
  const [row] = await testDb
    .insert(assistantInvolvements)
    .values({
      conversationId,
      triggeredBy: 'first_touch',
      lastAssistantAnswerAt: new Date(),
      createdAt: new Date(Date.now() - 60_000),
    })
    .returning()
  return row!
}

async function setRating(conversationId: ConversationId, csatRating: number) {
  await testDb.update(conversations).set({ csatRating }).where(eq(conversations.id, conversationId))
}

async function involvement(id: AssistantInvolvementId) {
  const [row] = await testDb
    .select({ status: assistantInvolvements.status, rating: assistantInvolvements.rating })
    .from(assistantInvolvements)
    .where(eq(assistantInvolvements.id, id))
  return row!
}

async function seedAnswer(conversationId: ConversationId) {
  const inv = await seedInvolvement(conversationId)
  const assistant = await ensureAssistantPrincipal(testDb)
  await testDb.insert(conversationMessages).values({
    conversationId,
    principalId: assistant.id,
    senderType: 'agent',
    content: 'The invoice is available under Billing.',
    isInternal: false,
    createdAt: inv.lastAssistantAnswerAt!,
  })
  return inv
}

it('leaves a follow-up unanswered when only the earlier answer is visible', async () => {
  const conversationId = await seedConversation()
  const inv = await seedAnswer(conversationId)
  const assistant = await ensureAssistantPrincipal(testDb)
  const at = (seconds: number) => new Date(inv.lastAssistantAnswerAt!.getTime() + seconds * 1000)
  await testDb.insert(conversationMessages).values([
    { conversationId, senderType: 'visitor', content: 'Which invoice?', createdAt: at(1) },
    {
      conversationId,
      senderType: 'agent',
      principalId: assistant.id,
      content: 'The latest one.',
      createdAt: at(2),
      deletedAt: at(3),
    },
  ])
  await testDb
    .update(assistantInvolvements)
    .set({ lastAssistantAnswerAt: at(2) })
    .where(eq(assistantInvolvements.id, inv.id))
  const eligible = await testDb
    .select()
    .from(assistantInvolvements)
    .where(hasUnansweredAssistantReply())
  expect.soft(eligible.map((row) => row.id)).not.toContain(inv.id)
  await finalizeStaleAssistantInvolvements(10, testDb, at(700))
  expect((await involvement(inv.id)).status).toBe('active')
})

describe('a changed rating and the AI outcome', () => {
  it('a change to a low rating takes back a confirmed resolution', async () => {
    const conversationId = await seedConversation()
    const inv = await seedAnswer(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_confirmed')

    await setRating(conversationId, 1)
    await reconcileResolutionAfterCsatChange(conversationId, 1, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('a change back up leaves a taken-back resolution assumed', async () => {
    const conversationId = await seedConversation()
    const inv = await seedAnswer(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    await setRating(conversationId, 1)
    await reconcileResolutionAfterCsatChange(conversationId, 1, submittedAt)
    await setRating(conversationId, 5)
    await reconcileResolutionAfterCsatChange(conversationId, 5, submittedAt)
    // Confirming again would raise assistant.resolved a second time.
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('an assumed resolution the rating never confirmed stays assumed on a low change', async () => {
    const conversationId = await seedConversation()
    const inv = await seedAnswer(conversationId)
    await testDb
      .update(assistantInvolvements)
      .set({ status: 'resolved_assumed', endedAt: new Date() })
      .where(eq(assistantInvolvements.id, inv.id))
    await reconcileResolutionAfterCsatChange(conversationId, 1, new Date())
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('a late confirm from the first rating does not undo a change to a low one', async () => {
    // First rating 5, changed to 2 before the queued confirm ran: the queued
    // job still carries the 5, but the rating on file is what counts.
    const conversationId = await seedConversation(2)
    const inv = await seedAnswer(conversationId)
    await confirmResolutionFromCsat(conversationId, 5, new Date())
    expect((await involvement(inv.id)).status).toBe('active')
  })

  it('a change to a high rating confirms, as a first high rating would', async () => {
    const conversationId = await seedConversation()
    const inv = await seedAnswer(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 2, submittedAt)
    expect((await involvement(inv.id)).status).toBe('active')

    await reconcileResolutionAfterCsatChange(conversationId, 4, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_confirmed')
  })

  it('a change between low ratings leaves an active involvement active', async () => {
    const conversationId = await seedConversation()
    const inv = await seedAnswer(conversationId)
    await reconcileResolutionAfterCsatChange(conversationId, 1, new Date())
    expect((await involvement(inv.id)).status).toBe('active')
  })
})

describe('a confirmation without a retained submission event', () => {
  for (const scenario of [
    'same answer',
    'no answer in transcript',
    'later question',
    'later answer',
    'different survey',
  ] as const) {
    it(scenario, async () => {
      const chat = await seedConversation(5)
      const session =
        scenario === 'no answer in transcript'
          ? await seedInvolvement(chat)
          : await seedAnswer(chat)
      const submittedAt = new Date()
      const later = new Date(submittedAt.getTime() + 1000)
      const [conversation] = await testDb
        .update(conversations)
        .set({
          csatSubmittedAt: scenario === 'different survey' ? later : submittedAt,
        })
        .where(eq(conversations.id, chat))
        .returning()
      if (scenario === 'later question' || scenario === 'later answer') {
        const visitor = scenario === 'later question'
        await testDb.insert(conversationMessages).values({
          conversationId: chat,
          principalId: visitor
            ? conversation.visitorPrincipalId
            : (await ensureAssistantPrincipal(testDb)).id,
          senderType: visitor ? 'visitor' : 'agent',
          content: visitor ? 'And the second charge?' : 'Your second charge was refunded.',
          isInternal: false,
          createdAt: later,
        })
      }
      await confirmResolutionFromCsat(chat, 5, submittedAt)
      expect((await involvement(session.id)).status).toBe(
        scenario === 'same answer' ? 'resolved_confirmed' : 'active'
      )
    })
  }
})

describe('the count saved with the original survey', () => {
  it.each([
    ['a visible answer that finished reporting late', 1, 'resolved_confirmed'],
    ['a zero count followed by a reply', 0, 'active'],
    ['a decreased count', 2, 'active'],
    ['a malformed count', '1', 'active'],
    ['an older event without the count', undefined, 'resolved_confirmed'],
  ] as const)('%s', async (_, saved, expected) => {
    const chat = await seedConversation(5)
    const session = await seedInvolvement(chat)
    const assistant = await ensureAssistantPrincipal(testDb)
    const submittedAt = new Date()
    await testDb
      .update(conversations)
      .set({ csatSubmittedAt: submittedAt })
      .where(eq(conversations.id, chat))
    await testDb.insert(conversationMessages).values({
      conversationId: chat,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'I refunded your subscription.',
      isInternal: false,
      createdAt: new Date(submittedAt.getTime() - 1000),
    })
    await testDb.insert(events).values({
      eventId: createId('event'),
      entityType: 'conversation',
      entityId: chat,
      type: 'conversation.csat_submitted',
      actorType: 'user',
      payload: { submittedAt: submittedAt.toISOString() },
      context: saved === undefined ? {} : { surveyMessageCount: saved },
    })
    if (saved === 1) {
      // The assistant sets its reporting clock separately after the message.
      await testDb
        .update(assistantInvolvements)
        .set({ lastAssistantAnswerAt: new Date(submittedAt.getTime() + 1000) })
        .where(eq(assistantInvolvements.id, session.id))
    }
    await confirmResolutionFromCsat(chat, 5, submittedAt)
    expect((await involvement(session.id)).status).toBe(expected)
  })
})

describe('the rating mirrored onto the involvement', () => {
  it('is the one on file, even when a late call carries an older rating', async () => {
    const conversationId = await seedConversation(1)
    const inv = await seedInvolvement(conversationId)
    const assistant = await ensureAssistantPrincipal(testDb)
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'Here is how to fix it',
      isInternal: false,
    })

    // The first submission's attribution lands after the change to 1.
    await attributeCsatIfLastHandler(conversationId, 5)

    expect((await involvement(inv.id)).rating).toBe(1)
  })
})

describe('attribution at the time of a saved survey', () => {
  const submittedAt = new Date('2026-01-10T13:00:00Z')
  const before = new Date('2026-01-10T12:00:00Z')
  const after = new Date('2026-01-10T14:00:00Z')

  async function answered() {
    const conversationId = await seedConversation(2)
    await testDb
      .update(conversations)
      .set({ csatSubmittedAt: submittedAt })
      .where(eq(conversations.id, conversationId))
    const inv = await seedInvolvement(conversationId)
    await testDb
      .update(assistantInvolvements)
      .set({ createdAt: before, lastAssistantAnswerAt: before })
      .where(eq(assistantInvolvements.id, inv.id))
    const assistant = await ensureAssistantPrincipal(testDb)
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'Your refund is on the March invoice.',
      isInternal: false,
      createdAt: before,
    })
    return { conversationId, inv }
  }

  it.each([
    ['assistant', 2],
    ['teammate', null],
    ['none', null],
    ['unknown', 2],
    [undefined, 2],
  ] as const)('uses the original respondent on correction (%s)', async (responder, expected) => {
    const { conversationId, inv } = await answered()
    // The remaining transcript ends in an AI answer. It only decides
    // attribution for older events or an unrecognised value.
    await testDb.insert(events).values({
      eventId: createId('event'),
      entityType: 'conversation',
      entityId: conversationId,
      type: 'conversation.csat_submitted',
      actorType: 'user',
      payload: { submittedAt: submittedAt.toISOString() },
      context: { surveyMessageCount: 1, surveyLastResponder: responder },
    })
    await reconcileResolutionAfterCsatChange(conversationId, 2, submittedAt)
    expect((await involvement(inv.id)).rating).toBe(expected)
    await setRating(conversationId, 5)
    await reconcileResolutionAfterCsatChange(conversationId, 5, submittedAt)
    expect((await involvement(inv.id)).status).toBe(
      expected === null ? 'active' : 'resolved_confirmed'
    )
  })

  it.each(['saved', 'pruned'])(
    'keeps credit for an answer removed after submission (%s)',
    async (evidence) => {
      const { conversationId, inv } = await answered()
      if (evidence === 'saved') {
        await testDb.insert(events).values({
          eventId: createId('event'),
          entityType: 'conversation',
          entityId: conversationId,
          type: 'conversation.csat_submitted',
          actorType: 'user',
          payload: { submittedAt: submittedAt.toISOString() },
          context: { surveyMessageCount: 1, surveyLastResponder: 'assistant' },
        })
      }
      await testDb
        .update(conversationMessages)
        .set({ deletedAt: after })
        .where(eq(conversationMessages.conversationId, conversationId))
      await setRating(conversationId, 5)
      await reconcileResolutionAfterCsatChange(conversationId, 5, submittedAt)
      expect(await involvement(inv.id)).toMatchObject({ rating: 5, status: 'resolved_confirmed' })
    }
  )

  it.each(['teammate', 'none'] as const)(
    'still retracts an earlier confirmation (%s)',
    async (responder) => {
      const { conversationId, inv } = await answered()
      await testDb.insert(events).values({
        eventId: createId('event'),
        entityType: 'conversation',
        entityId: conversationId,
        type: 'conversation.csat_submitted',
        actorType: 'user',
        payload: { submittedAt: submittedAt.toISOString() },
        context: { surveyMessageCount: 1, surveyLastResponder: responder },
      })
      await testDb
        .update(assistantInvolvements)
        .set({ status: 'resolved_confirmed', endedAt: submittedAt })
        .where(eq(assistantInvolvements.id, inv.id))
      await reconcileResolutionAfterCsatChange(conversationId, 2, submittedAt)
      expect(await involvement(inv.id)).toMatchObject({ status: 'resolved_assumed', rating: null })
    }
  )

  it.each([
    ['statusIncidentLinkId', 2],
    ['repliedAllFromTicketId', 2],
    ['crossPostedFromTicketId', null],
  ] as const)('checks the original reply after pruning (%s)', async (key, expected) => {
    const { conversationId, inv } = await answered()
    const [teammate] = await testDb
      .insert(principal)
      .values({ role: 'user', type: 'anonymous', createdAt: before })
      .returning()
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: teammate.id,
      senderType: 'agent',
      isInternal: false,
      content: 'Invoice exports are available again.',
      metadata: { [key]: createId('ticket') },
      createdAt: new Date(submittedAt.getTime() - 1000),
    })
    await reconcileResolutionAfterCsatChange(conversationId, 2, submittedAt)
    expect((await involvement(inv.id)).rating).toBe(expected)
    await setRating(conversationId, 5)
    await reconcileResolutionAfterCsatChange(conversationId, 5, submittedAt)
    expect((await involvement(inv.id)).status).toBe(
      expected === null ? 'active' : 'resolved_confirmed'
    )
  })

  it.each([
    'share',
    'caption',
    'file',
    'image',
    'ticket',
    'no document',
    'empty document',
    'missing id',
  ] as const)('distinguishes a standalone post share from a reply (%s)', async (variant) => {
    const { conversationId } = await answered()
    const [person] = await testDb
      .insert(principal)
      .values({ role: 'user', type: 'anonymous', createdAt: before })
      .returning()
    const doc = postEmbedDoc(createId('post'))
    if (variant === 'image') doc.content!.push({ type: 'image', attrs: { src: '/receipt.png' } })
    if (variant === 'missing id') delete doc.content![0].attrs!.id
    const contentJson =
      variant === 'ticket'
        ? ticketEmbedDoc(createId('ticket'))
        : variant === 'no document'
          ? null
          : variant === 'empty document'
            ? { type: 'doc' }
            : doc
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: person.id,
      senderType: 'agent',
      isInternal: false,
      createdAt: new Date(submittedAt.getTime() - 1000),
      content: variant === 'caption' ? 'I have refunded that charge.' : '',
      contentJson,
      attachments:
        variant === 'file'
          ? [
              {
                url: '/invoice.pdf',
                name: 'invoice.pdf',
                contentType: 'application/pdf',
                size: 305,
              },
            ]
          : null,
    })
    await testDb.transaction(async (tx) => {
      const saved = await captureSurvey(tx, conversationId)
      expect(saved).toMatchObject({
        surveyLastResponder: variant === 'share' ? 'assistant' : 'teammate',
        surveyMessageCount: 1,
      })
      // An earlier survey without a receipt keeps its transcript fallback.
      expect((await readSurvey(tx, conversationId, submittedAt)).responder).toBe('teammate')
      expect((await readSurvey(tx, conversationId)).responder).toBe('teammate')
      await tx.insert(events).values({
        eventId: createId('event'),
        entityType: 'conversation',
        entityId: conversationId,
        type: 'conversation.csat_submitted',
        actorType: 'user',
        payload: { submittedAt: submittedAt.toISOString() },
        context: saved,
      })
      expect((await readSurvey(tx, conversationId, submittedAt)).responder).toBe(
        saved.surveyLastResponder
      )
    })
  })

  it('looks past a workflow prompt when the submission event has been pruned', async () => {
    const { conversationId, inv } = await answered()
    const assistant = await ensureAssistantPrincipal(testDb)
    const [person] = await testDb
      .insert(principal)
      .values({ role: 'user', type: 'anonymous', createdAt: before })
      .returning()
    await testDb.insert(conversationMessages).values([
      {
        conversationId,
        principalId: person.id,
        senderType: 'agent',
        isInternal: false,
        content: 'I have refunded that charge.',
        createdAt: new Date(submittedAt.getTime() - 2000),
      },
      {
        conversationId,
        principalId: assistant.id,
        senderType: 'agent',
        isInternal: false,
        content: 'Thanks for getting in touch.',
        metadata: {
          block: { v: 1, kind: 'message', nodeId: 'thanks', runId: 'run', waiting: false },
        },
        createdAt: new Date(submittedAt.getTime() - 1000),
      },
    ])
    await attributeCsatIfLastHandler(conversationId, 2)
    expect((await involvement(inv.id)).rating).toBeNull()
    await setRating(conversationId, 5)
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    expect((await involvement(inv.id)).status).toBe('active')
  })

  it('recovers the score for the rated answer without assigning it to a later involvement', async () => {
    const { conversationId, inv } = await answered()
    await testDb
      .update(assistantInvolvements)
      .set({ status: 'resolved_confirmed', endedAt: submittedAt })
      .where(eq(assistantInvolvements.id, inv.id))
    const next = await seedInvolvement(conversationId)
    await testDb
      .update(assistantInvolvements)
      .set({ createdAt: after, lastAssistantAnswerAt: after })
      .where(eq(assistantInvolvements.id, next.id))
    await confirmResolutionFromCsat(conversationId, 2, submittedAt)
    await attributeCsatIfLastHandler(conversationId, 5)
    expect(await involvement(inv.id)).toMatchObject({ status: 'resolved_assumed', rating: 2 })
    expect(await involvement(next.id)).toMatchObject({ status: 'active', rating: null })
  })

  it.each(['visible', 'deleted before', 'deleted after'] as const)(
    'checks who last replied when the rating was saved (teammate reply %s)',
    async (visibility) => {
      const { conversationId, inv } = await answered()
      await testDb
        .update(assistantInvolvements)
        .set({ status: 'resolved_confirmed', endedAt: submittedAt })
        .where(eq(assistantInvolvements.id, inv.id))
      const [person] = await testDb
        .insert(principal)
        .values({ role: 'user', type: 'anonymous', createdAt: before })
        .returning()
      await testDb.insert(conversationMessages).values({
        conversationId,
        principalId: person.id,
        senderType: 'agent',
        content: 'I can help with that refund.',
        isInternal: false,
        createdAt: new Date('2026-01-10T12:30:00Z'),
        deletedAt:
          visibility === 'visible'
            ? null
            : visibility === 'deleted after'
              ? after
              : new Date('2026-01-10T12:59:00Z'),
      })
      await confirmResolutionFromCsat(conversationId, 2, submittedAt)
      await attributeCsatIfLastHandler(conversationId, 2)
      expect(await involvement(inv.id)).toMatchObject({
        status: 'resolved_assumed',
        rating: visibility === 'deleted before' ? 2 : null,
      })
    }
  )

  it('recovers a score for a handed-off answer without changing the handoff', async () => {
    const { conversationId, inv } = await answered()
    await testDb
      .update(assistantInvolvements)
      .set({ status: 'handed_off', endedAt: submittedAt })
      .where(eq(assistantInvolvements.id, inv.id))
    await confirmResolutionFromCsat(conversationId, 2, submittedAt)
    expect(await involvement(inv.id)).toMatchObject({ status: 'handed_off', rating: 2 })
  })

  it('ignores a delayed reaction for a different survey', async () => {
    const { conversationId, inv } = await answered()
    await testDb
      .update(assistantInvolvements)
      .set({ status: 'resolved_confirmed', endedAt: submittedAt, rating: 5 })
      .where(eq(assistantInvolvements.id, inv.id))
    await testDb
      .update(conversations)
      .set({ csatSubmittedAt: after })
      .where(eq(conversations.id, conversationId))
    await confirmResolutionFromCsat(conversationId, 2, submittedAt)
    expect(await involvement(inv.id)).toMatchObject({ status: 'resolved_confirmed', rating: 5 })
  })

  it('uses the score on file for a delayed correction', async () => {
    const { conversationId, inv } = await answered()
    await setRating(conversationId, 5)
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    await reconcileResolutionAfterCsatChange(conversationId, 2, submittedAt)
    expect(await involvement(inv.id)).toMatchObject({ status: 'resolved_confirmed', rating: 5 })
  })
})
