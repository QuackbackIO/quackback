/**
 * One English sentence, ending in a mark, for every visitor place that shows
 * text people wrote (tests/support/languages-rtl-walk.spec.ts): the
 * workspace's name, a board, a post status, a tag, a post on them, a roadmap
 * with a column, a help center collection and article (its body with a table
 * and a list), a status page component with an incident, and a customer
 * ticket with a type and an answer the customer sees.
 *
 * Every record is removed again by `remove`, so the isolated job's later specs
 * see the workspace as it was.
 */
import type { APIRequestContext, Playwright } from '@playwright/test'
import { expect } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { supportDb } from './db'
import { seedArticle, seedCollection, type SeededArticle, type SeededCollection } from './languages'
import { bustSettingsCache } from './isolated-settings'
import { createTicketTypeRow, pairedConversationId, ticketApi } from './tickets'
import { mintCustomer } from './widget-portal'

export interface WrittenEverywhere {
  board: { id: string; slug: string; name: string }
  status: { id: string; name: string }
  tag: { id: string; name: string }
  post: { id: string; title: string; text: string }
  /** The post's author, a customer with a public profile. */
  author: { principalId: string; name: string }
  roadmap: { id: string; name: string; description: string; column: string }
  collection: SeededCollection & { description: string }
  article: SeededArticle
  component: { id: string; name: string }
  incident: { id: string; title: string; body: string }
  /** The workspace's name while the records live. */
  workspace: string
  /** The article body's table header cells and list items, in order. */
  articleTable: [string, string]
  articleList: [string, string]
  /** A ticket the post's author filed, with its backing conversation. */
  ticket: {
    conversationId: string
    title: string
    typeName: string
    fieldLabel: string
    answer: string
  }
  /** The post's author as a TypeID user, for a signed-in session. */
  authorUserId: string
  remove: () => Promise<void>
}

async function created(api: APIRequestContext, path: string, data: Record<string, unknown>) {
  const res = await api.post(path, { data })
  const text = await res.text()
  expect(res.ok(), `${path}: ${text}`).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

/** Seed every record, each named with `word` so a run finds its own. */
export async function seedWrittenEverywhere(
  playwright: Playwright,
  baseURL: string | undefined,
  word: string
): Promise<WrittenEverywhere> {
  const api = await ticketApi(playwright, baseURL)
  const undo: Array<() => Promise<unknown>> = []
  const remove = async () => {
    for (const step of undo.reverse()) await step()
    await api.dispose()
  }
  try {
    const board = { slug: `ideas-${word}`, name: `Ideas ${word}.`, id: '' }
    board.id = await created(api, '/api/v1/boards', { name: board.name, slug: board.slug })
    undo.push(() => api.delete(`/api/v1/boards/${board.id}`))

    const status = { name: `Planned ${word}.`, id: '' }
    status.id = await created(api, '/api/v1/statuses', {
      name: status.name,
      slug: `planned_${word}`,
      color: '#3b82f6',
      category: 'active',
      showOnRoadmap: true,
    })
    undo.push(() => api.delete(`/api/v1/statuses/${status.id}`))

    const tag = { name: `Ready ${word}!`, id: '' }
    tag.id = await created(api, '/api/v1/tags', { name: tag.name, isPublic: true })
    undo.push(() => api.delete(`/api/v1/tags/${tag.id}`))

    const title = `Dark mode ${word}?`
    const text = `Would pay extra ${word}.`
    const postId = await created(api, '/api/v1/posts', {
      boardId: board.id,
      title,
      content: text,
      tagIds: [tag.id],
    })
    // Removed before its status, which refuses to go while a post uses it.
    undo.push(() => api.delete(`/api/v1/posts/${postId}`))
    const moved = await api.patch(`/api/v1/posts/${postId}`, { data: { statusId: status.id } })
    expect(moved.ok(), await moved.text()).toBe(true)
    // Written by a customer, whose profile lists it.
    const author = await mintCustomer({
      email: `author-${word}@customers.example`,
      name: `Rowan ${word}.`,
    })
    await supportDb()`UPDATE posts SET principal_id = ${author.principalUuid}
      WHERE id = ${toUuid(postId)}`

    const roadmap = {
      name: `Next up ${word}.`,
      description: `What we build next ${word}.`,
      column: `Soon ${word}.`,
      id: '',
    }
    roadmap.id = await created(api, '/api/v1/roadmaps', {
      name: roadmap.name,
      slug: `next-${word}`,
      description: roadmap.description,
      visibility: 'public',
      columns: [{ statusId: status.id, name: roadmap.column, color: '#3b82f6', position: 0 }],
    })
    undo.push(() => api.delete(`/api/v1/roadmaps/${roadmap.id}`))

    const sql = supportDb()
    const description = `Payments and invoices ${word}.`
    const collection = { ...(await seedCollection({ name: `Billing ${word}.` })), description }
    // First in every list of collections.
    await sql`UPDATE kb_categories SET description = ${description}, position = -100
      WHERE id = ${collection.uuid}`
    undo.push(() => sql`UPDATE kb_categories SET deleted_at = NOW() WHERE id = ${collection.uuid}`)
    const article = await seedArticle(collection, {
      title: `Update your card ${word}.`,
      body: `Open the billing settings ${word}.`,
    })
    // The body also lays out a two-column table and a list.
    const articleTable: [string, string] = [`Plan ${word}`, `Price ${word}`]
    const articleList: [string, string] = [`Open settings ${word}.`, `Pick a plan ${word}.`]
    const cell = (type: 'tableHeader' | 'tableCell', text: string) => ({
      type,
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })
    const item = (text: string) => ({
      type: 'listItem',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: article.body }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: articleTable.map((t) => cell('tableHeader', t)) },
            { type: 'tableRow', content: [cell('tableCell', 'Pro'), cell('tableCell', '10')] },
          ],
        },
        { type: 'bulletList', content: articleList.map(item) },
      ],
    }
    await sql`UPDATE kb_articles SET content_json = ${sql.json(doc)} WHERE id = ${article.uuid}`

    const component = { name: `Checkout API ${word}.`, id: '' }
    component.id = await created(api, '/api/v1/status/services', { name: component.name })
    // The REST API has no delete; later status specs expect no open records.
    undo.push(
      () => sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(component.id)}`
    )
    const incident = {
      title: `Slow pages ${word}.`,
      body: `We are looking into it ${word}.`,
      id: '',
    }
    incident.id = await created(api, '/api/v1/status/incidents', {
      kind: 'incident',
      title: incident.title,
      status: 'investigating',
      affectedComponents: [{ componentId: component.id, componentStatus: 'partial_outage' }],
      body: incident.body,
      notifySubscribers: false,
    })
    undo.push(
      () => sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(incident.id)}`
    )

    // The workspace's name, back as it was afterwards.
    const workspace = `Acme ${word}.`
    const [{ name: oldName }] = await sql<{ name: string }[]>`SELECT name FROM settings LIMIT 1`
    await sql`UPDATE settings SET name = ${workspace}`
    undo.push(async () => {
      await sql`UPDATE settings SET name = ${oldName}`
      await bustSettingsCache()
    })
    await bustSettingsCache()

    // A ticket the author filed, of a type with an answer the customer sees.
    const typeName = `Billing help ${word}.`
    const fieldLabel = `Order number ${word}?`
    const answer = `Paid twice ${word}.`
    const typeId = await createTicketTypeRow({
      name: typeName,
      category: 'customer',
      fields: [
        {
          key: 'order_ref',
          label: fieldLabel,
          type: 'text',
          required: false,
          visibleToCustomer: true,
        },
      ],
    })
    undo.push(
      () =>
        sql`UPDATE ticket_types SET deleted_at = NOW() WHERE id = ${toUuid(typeId as `ticket_type_${string}`)}`
    )
    const ticketTitle = `Refund my order ${word}.`
    const ticketId = await created(api, '/api/v1/tickets', {
      ticketTypeId: typeId,
      title: ticketTitle,
      description: `Charged twice ${word}.`,
      requesterPrincipalId: author.principalId,
    })
    await sql`UPDATE tickets SET custom_attributes = ${sql.json({ order_ref: answer })}
      WHERE id = ${toUuid(ticketId as `ticket_${string}`)}`
    undo.push(
      () =>
        sql`UPDATE tickets SET deleted_at = NOW() WHERE id = ${toUuid(ticketId as `ticket_${string}`)}`
    )
    const conversationId = await pairedConversationId(ticketId)
    expect(conversationId, 'the ticket has a backing conversation').not.toBeNull()
    undo.push(
      () => sql`UPDATE conversations SET status = 'closed'
        WHERE id = ${toUuid(conversationId as `conversation_${string}`)}`
    )

    return {
      workspace,
      articleTable,
      articleList,
      ticket: { conversationId: conversationId!, title: ticketTitle, typeName, fieldLabel, answer },
      authorUserId: author.userId,
      board,
      status,
      tag,
      post: { id: postId, title, text },
      author: { principalId: author.principalId, name: author.name },
      roadmap,
      collection,
      article,
      component,
      incident,
      remove,
    }
  } catch (err) {
    await remove()
    throw err
  }
}
