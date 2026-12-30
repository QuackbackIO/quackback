import { createVisitor, openWidgetAs } from '../../support/visitors'
import { supportDb } from '../../support/db'
import { messagesOf } from '../../support/inbox'
import { seedConv, uuidOf, type Wire } from '../../support/api-client'
import { expect } from '../../support/fixtures'
import { collections, test } from '../../product/rest-journeys'

collections([
  {
    title: 'API-R-211 an agent field keeps its source and type',
    path: 'conversation-attributes',
    scope: 'write:chat',
    permission: 'conversation.manage',
    archive: true,
    fields: (label) => ({
      key: label.replaceAll('-', '_'),
      label,
      fieldType: 'text',
      sourceHint: 'agent',
    }),
  },
  {
    title: 'API-R-212 a conversation tag keeps its color',
    path: 'conversation-tags',
    scope: 'write:chat',
    permission: 'conversation.manage_tags',
    fields: (name) => ({ name, color: '#6372fa' }),
  },
  {
    title: 'API-R-213 a private back office ticket type stays off intake forms',
    path: 'ticket-types',
    scope: 'write:chat',
    permission: 'ticket.manage_types',
    detail: true,
    fields: (name) => ({ name, category: 'back_office', intakeVisible: false }),
  },
])

test(
  'API-R-214 saving a visitor message twice creates one bookmark',
  { tag: '@core' },
  async ({ rest: { reader, writer }, marker }) => {
    const { conversationId, message } = await seedConv(marker)
    const [first] = await reader.get(`conversations/${conversationId}/messages`)
    const messageId = first.id
    const path = `messages/${messageId}`
    expect(await reader.get(path)).toMatchObject({
      id: messageId,
      conversationId,
      content: message,
      isInternal: false,
    })
    const saved = async () =>
      (await reader.get('messages/saved')).filter((row: Wire) => row.messageId === messageId)
    expect(await saved()).toEqual([])
    await reader.refused('PUT', path + '/saved', undefined, 'write:chat', 'conversation.note')
    expect(await saved()).toEqual([])
    try {
      await writer.request('PUT', path + '/saved')
      await writer.request('PUT', path + '/saved')
      expect(await saved()).toMatchObject([
        { messageId, conversationId, preview: message, ticketId: null },
      ])
    } finally {
      await writer.remove(path + '/saved')
    }
    expect(await saved()).toEqual([])
  }
)

test(
  'API-R-226 the attribute report counts a conversation once after a repeated edit',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const { conversationId } = await seedConv(marker)
    const key = marker.replaceAll('-', '_')
    const { id } = await writer.create('conversation-attributes', {
      label: marker,
      key,
      fieldType: 'text',
    })
    try {
      const path = `conversations/${conversationId}/attributes`
      const report = `analytics/attributes?period=7d&key=${key}`
      const input = { key, value: 'Returns' }
      await reader.refused('PATCH', path, input, 'write:chat', 'conversation.set_attributes')
      expect((await reader.get(report)).values).toEqual([])
      for (let attempt = 0; attempt < 2; attempt++) await writer.request('PATCH', path, input)
      expect(await reader.get(path)).toMatchObject({
        id: conversationId,
        customAttributes: { [key]: { v: 'Returns', src: 'teammate' } },
      })
      expect((await reader.get(report)).values).toEqual([{ value: 'Returns', count: 1 }])
    } finally {
      await writer.request('POST', `conversation-attributes/${id}/archive`)
    }
  }
)

test(
  'API-R-227 a teammate watches and unwatches a ticket with a personal key',
  { tag: '@core' },
  async ({ rest: { reader, writer }, marker }) => {
    const { id } = await writer.create('tickets', { title: marker, type: 'back_office' })
    const { scopePrincipalId: principalId } = await reader.get('me')
    const path = `tickets/${id}`
    const watchers = async () =>
      (await reader.get(path + '/watchers')).filter((row: Wire) => row.principalId === principalId)
    const off = { watching: false, reason: null, mutedUntil: null }
    await writer.request('POST', path + '/unwatch')
    await reader.refused('POST', path + '/watch', undefined, 'write:account')
    expect(await reader.get(path + '/watch')).toEqual(off)
    expect(await watchers()).toEqual([])
    await writer.request('POST', path + '/watch')
    expect(await reader.get(path + '/watch')).toEqual({
      watching: true,
      reason: 'manual',
      mutedUntil: null,
    })
    expect(await watchers()).toMatchObject([{ principalId, reason: 'manual', mutedUntil: null }])
    await writer.request('POST', path + '/unwatch')
    expect(await reader.get(path + '/watch')).toEqual(off)
  }
)

test(
  'API-R-228 resolving a linked incident sends the planned reply once to the visitor',
  { tag: '@core' },
  async ({ playwright, browser, rest: { writer, reader }, marker }) => {
    test.setTimeout(90_000)
    const visitor = await createVisitor(playwright)
    const question = `Is search working? ${marker}`
    const { conversationId } = await visitor.send(question)
    const path = `conversations/${conversationId}/incident`
    const name = `Search ${marker}`
    const config = { name, showUptime: true }
    const monitors = async () =>
      (await reader.get('status/monitors')).filter((row: Wire) => row.name === name)
    await reader.refused('POST', 'status/monitors', config, 'write:feedback', 'status_page.manage')
    expect(await monitors()).toEqual([])
    const monitor = await writer.create('status/monitors', config)
    const service = `status/monitors/${monitor.id}`
    try {
      expect(await monitors()).toMatchObject([{ id: monitor.id, name }])
      expect(await reader.get(service)).toMatchObject({
        name,
        checkType: 'manual',
        status: 'operational',
      })
      const uptime = await reader.get(service + '/uptime?days=1')
      expect(uptime.days).toMatchObject([{ incidents: 0 }])
      expect(uptime.componentId).toBe(monitor.id)
      const title = `Delayed results ${marker}`
      const lookup = `status/incidents/linkable?query=${marker}`
      const input = {
        kind: 'incident',
        title,
        status: 'investigating',
        body: 'Checking search.',
        notifySubscribers: false,
        affectedComponents: [{ componentId: monitor.id, componentStatus: 'major_outage' }],
      }
      await reader.refused(
        'POST',
        'status/incidents',
        input,
        'write:feedback',
        'status_page.publish'
      )
      expect(await reader.get(lookup)).toEqual([])
      expect((await reader.get(service)).status).toBe('operational')
      const { id } = await writer.create('status/incidents', input)
      const incident = `status/incidents/${id}`
      try {
        expect((await reader.get(service)).status).toBe('major_outage')
        expect(await reader.get(lookup)).toMatchObject([
          { id, name: title, posted: true, lifecycle: 'investigating', impact: 'critical' },
        ])
        await reader.refused(
          'POST',
          path,
          { targetId: id },
          'write:feedback',
          'status_page.publish'
        )
        expect(await reader.get(path)).toEqual({ link: null })
        expect((await reader.get(incident + '/conversations')).conversations).toEqual([])
        const { linkId } = await writer.request('POST', path, { targetId: id })
        const body = `Search is working again. ${marker}`
        const before = await reader.get(path)
        await reader.refused(
          'PUT',
          incident + '/reply',
          { body },
          'write:feedback',
          'status_page.publish'
        )
        expect(await reader.get(path)).toEqual(before)
        expect(await writer.request('PUT', incident + '/reply', { body })).toEqual({
          planned: true,
        })
        expect(await reader.get(path)).toMatchObject({
          link: { linkId, replyState: 'pending', target: { id, reply: { body } } },
        })
        await writer.create(incident + '/updates', { status: 'resolved', body: 'Index restored.' })
        const threads = async () => (await reader.get(incident + '/conversations')).conversations
        const jobs = () => supportDb()`SELECT status FROM job_queue
          WHERE queue = 'status-linked-replies' AND payload->>'incidentId' = ${id}`
        await expect.poll(jobs, { timeout: 30_000 }).toEqual([{ status: 'succeeded' }])
        expect(await threads()).toMatchObject([
          { linkId, conversationId, replyState: 'sent', replyError: null },
        ])
        expect(await writer.request('POST', incident + '/retry-replies')).toEqual({ queued: 0 })
        expect(await jobs()).toEqual([{ status: 'succeeded' }])
        expect(await reader.get(lookup)).toEqual([])
        expect((await reader.get(service)).status).toBe('operational')
        const page = await openWidgetAs(browser, visitor, question, conversationId)
        await expect(page.getByText(body, { exact: true })).toBeVisible()
        await expect(page.getByText(body, { exact: true })).toHaveCount(1)
        await page.close()
        expect(
          (await messagesOf(uuidOf(conversationId))).filter(
            (row) => row.metadata?.statusIncidentLinkId === linkId
          )
        ).toMatchObject([{ sender_type: 'agent', content: body, is_internal: false }])
      } finally {
        await writer.remove(incident)
      }
    } finally {
      await visitor.dispose()
      await writer.request('DELETE', service, undefined, 204)
    }
  }
)

test(
  'API-R-234 a macro preview leaves the chat alone and apply sets priority without sending the draft',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const { conversationId, message } = await seedConv(marker)
    const thread = `conversations/${conversationId}`
    const actions = [{ type: 'set_priority', priority: 'high' }]
    const body = `We are checking this. ${marker}`
    const { id } = await writer.create('macros', { name: marker, scope: 'support', body, actions })
    const path = `macros/${id}`
    try {
      const draft = { conversationId, body, actions }
      expect(await reader.get(`${path}/preview?conversationId=${conversationId}`)).toEqual(draft)
      expect((await reader.get(thread)).priority).toBe('none')
      await reader.refused(
        'POST',
        path + '/apply',
        { conversationId },
        'write:chat',
        'conversation.reply'
      )
      expect((await reader.get(thread)).priority).toBe('none')
      expect(await writer.request('POST', path + '/apply', { conversationId })).toEqual({
        ...draft,
        applied: ['priority high'],
        sent: false,
      })
      expect((await reader.get(thread)).priority).toBe('high')
      expect(await reader.get(thread + '/messages')).toMatchObject([
        { content: message, senderType: 'visitor' },
      ])
    } finally {
      await writer.remove(path)
    }
  }
)

test(
  'API-R-235 a ticket status change preserves the public stage',
  { tag: '@core' },
  async ({ rest: { reader, writer }, marker }) => {
    const input = {
      name: marker,
      color: '#859fc6',
      category: 'pending',
      publicStage: 'awaiting_requester',
    }
    const { id } = await writer.create('ticket-statuses', input)
    const path = `ticket-statuses/${id}`
    const color = '#336699'
    const rows = async () =>
      (await reader.get('ticket-statuses')).filter((row: Wire) => row.id === id)
    try {
      const expected = {
        id,
        name: marker,
        color: input.color,
        category: 'pending',
        stage: 'awaiting_requester',
      }
      await reader.refused('PATCH', path, { color }, 'write:chat', 'ticket.manage_types')
      expect(await rows()).toMatchObject([expected])
      await writer.request('PATCH', path, { color })
      expect(await rows()).toMatchObject([{ ...expected, color }])
    } finally {
      await writer.remove(path)
    }
    expect(await rows()).toEqual([])
  }
)
