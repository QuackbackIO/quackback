/**
 * One English sentence, ending in a mark, for every visitor place that shows
 * text people wrote (tests/support/languages-rtl-walk.spec.ts): the
 * workspace's name, a board, a post status, a tag, a post on them, a roadmap
 * with a column, a help center collection and article (its body with a table
 * and a list), a status page component with an incident, and a customer
 * ticket with a type and an answer the customer sees, a changelog entry with
 * a category, the AI agent's name, a board's custom field, a customer's
 * comment and a pinned team reply under a team member's name, a status
 * component's description, and (through `writtenSettings`) the settings
 * fields the workspace writes for visitors.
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
import { SUPPORT_PEOPLE } from './people'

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
  component: { id: string; name: string; description: string }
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
  changelog: { id: string; title: string; body: string; category: string }
  /** The AI agent's name, shown to visitors in the widget. */
  assistant: string
  /** The board's custom field, asked on the new-post form. */
  boardField: string
  /** A customer's comment on the post, and a team reply pinned to it. */
  comment: string
  teamReply: string
  /** The replying team member's name. */
  teamMember: string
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

    // A board field the new-post form asks for.
    const boardField = `Which plan are you on ${word}?`
    await supportDb()`UPDATE boards SET settings = settings || ${supportDb().json({
      customFields: [{ key: 'plan', label: boardField, type: 'text', required: false }],
    })} WHERE id = ${toUuid(board.id as `board_${string}`)}`

    // A team member's reply, pinned, under the comment the author left.
    const comment = `Same here, every evening ${word}.`
    const teamReply = `On our list for spring ${word}.`
    const teamMember = `Morgan ${word}.`
    // Comments show the principal's display name.
    const [{ name: oldMember }] = await supportDb()<{ name: string | null }[]>`
      SELECT p.display_name AS name FROM principal p JOIN "user" u ON u.id = p.user_id
      WHERE u.email = ${SUPPORT_PEOPLE.admin.email}`
    await supportDb()`UPDATE principal SET display_name = ${teamMember}
      WHERE user_id = (SELECT id FROM "user" WHERE email = ${SUPPORT_PEOPLE.admin.email})`
    undo.push(
      () => supportDb()`UPDATE principal SET display_name = ${oldMember}
        WHERE user_id = (SELECT id FROM "user" WHERE email = ${SUPPORT_PEOPLE.admin.email})`
    )
    await created(api, `/api/v1/posts/${postId}/comments`, {
      content: comment,
      authorPrincipalId: author.principalId,
    })
    const replyId = await created(api, `/api/v1/posts/${postId}/comments`, { content: teamReply })
    await supportDb()`UPDATE posts SET pinned_comment_id = ${toUuid(replyId as `post_comment_${string}`)}
      WHERE id = ${toUuid(postId)}`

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
    // Written by the post's author, whose name the article and collection show.
    await sql`UPDATE kb_articles SET principal_id = ${author.principalUuid} WHERE id = ${article.uuid}`

    const component = {
      name: `Checkout API ${word}.`,
      description: `Card payments at checkout ${word}.`,
      id: '',
    }
    component.id = await created(api, '/api/v1/status/services', { name: component.name })
    await sql`UPDATE status_components SET description = ${component.description}
      WHERE id = ${toUuid(component.id)}`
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

    // A published changelog entry in a category.
    const changelog = {
      title: `Faster exports ${word}.`,
      body: `Exports run twice as fast ${word}.`,
      category: `Speed ${word}.`,
      id: '',
    }
    changelog.id = await created(api, '/api/v1/changelog', {
      title: changelog.title,
      content: changelog.body,
      publishedAt: new Date(Date.now() - 60_000).toISOString(),
    })
    undo.push(() => api.delete(`/api/v1/changelog/${changelog.id}`))
    const [{ id: categoryId }] = await sql<{ id: string }[]>`
      INSERT INTO changelog_categories (id, name, color, position)
      VALUES (gen_random_uuid(), ${changelog.category}, '#3b82f6', -100) RETURNING id`
    undo.push(() => sql`DELETE FROM changelog_categories WHERE id = ${categoryId}`)
    await sql`INSERT INTO changelog_entry_categories (changelog_entry_id, category_id)
      VALUES (${toUuid(changelog.id as `changelog_${string}`)}, ${categoryId})`

    // The AI agent's name, back as it was afterwards.
    const assistant = `Avery ${word}.`
    const [{ name: oldAssistant }] = await sql<{ name: string | null }[]>`
      SELECT assistant_config->'identity'->>'name' AS name FROM settings LIMIT 1`
    await sql`UPDATE settings SET assistant_config =
      jsonb_set(assistant_config, '{identity,name}', to_jsonb(${assistant}::text))`
    undo.push(async () => {
      if (oldAssistant !== null) {
        await sql`UPDATE settings SET assistant_config =
          jsonb_set(assistant_config, '{identity,name}', to_jsonb(${oldAssistant}::text))`
      }
      await bustSettingsCache()
    })
    await bustSettingsCache()

    return {
      workspace,
      articleTable,
      articleList,
      ticket: { conversationId: conversationId!, title: ticketTitle, typeName, fieldLabel, answer },
      authorUserId: author.userId,
      changelog,
      assistant,
      boardField,
      comment,
      teamReply,
      teamMember,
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

/**
 * The settings fields the workspace writes for visitors, each an English
 * sentence holding `word`, the help center home's words those for visitors in
 * `locale`: `patch` for `withSettings`, `text` by field.
 */
export function writtenSettings(word: string, locale: string) {
  const text = {
    statusDescription: `Our live status ${word}.`,
    hcTitle: `Find answers ${word}.`,
    hcDescription: `Guides for every plan ${word}.`,
    hcLink: `Our blog ${word}.`,
    welcomeCard: `Tell us what to build ${word}.`,
    widgetGreeting: `Hi there ${word}!`,
    widgetSubtitle: `Ask us anything ${word}.`,
    cardTitle: `Read the guide ${word}.`,
    cardSubtitle: `Ten minutes to start ${word}.`,
    teamName: `Support crew ${word}.`,
    welcomeMessage: `Ask away ${word}.`,
  }
  const paragraph = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
  return {
    text,
    patch: {
      metadata: { 'statusSettings.pageDescription': text.statusDescription },
      help_center_config: {
        // The help center home's words for visitors in `locale`.
        [`locales.chrome.${locale}`]: {
          homepageTitle: text.hcTitle,
          homepageDescription: text.hcDescription,
          searchPlaceholder: '',
        },
        headerLinks: [{ label: text.hcLink, url: 'https://example.com/blog' }],
      },
      portal_config: {
        'welcomeCard.body': { type: 'doc', content: [paragraph(text.welcomeCard)] },
      },
      widget_config: {
        'tabs.home': true,
        'tabs.changelog': true,
        'home.greeting': text.widgetGreeting,
        'home.subtitle': text.widgetSubtitle,
        'home.cards': [
          { id: 'feedback', type: 'feedback' },
          { id: 'chat', type: 'new_conversation' },
          {
            id: 'guide',
            type: 'link',
            title: text.cardTitle,
            subtitle: text.cardSubtitle,
            url: 'https://example.com/guide',
          },
        ],
        'messenger.teamName': text.teamName,
        'messenger.welcomeMessage': text.welcomeMessage,
      },
    },
  }
}
