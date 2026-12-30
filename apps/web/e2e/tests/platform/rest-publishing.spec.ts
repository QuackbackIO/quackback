import { createHash } from 'node:crypto'
import { generateId, toUuid } from '@quackback/ids'
import { expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { uuid } from '../../product/api-rest-feedback'
import type { Wire } from '../../support/api-client'
import { test } from '../../product/rest-journeys'

test(
  'API-R-215 a board access change records one audit entry',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const { id } = await writer.create('boards', { name: marker })
    try {
      const path = `boards/${id}/access`
      const before = await reader.get(path)
      expect(before.access.view).toBe('anonymous')
      const access = {
        ...before.access,
        view: 'team',
        vote: 'team',
        comment: 'team',
        submit: 'team',
      }
      const change = { revision: before.revision, access }
      const events = async () =>
        (await reader.get('audit?eventType=board.access.changed')).filter(
          (row: Wire) => row.targetId === id
        )
      await reader.refused('PUT', path, change, 'write:feedback', 'board.manage')
      expect(await reader.get(path)).toEqual(before)
      expect(await events()).toEqual([])
      await writer.request('PUT', path, change)
      const saved = await reader.get(path)
      expect(saved.access).toEqual(access)
      expect(saved.revision).not.toEqual(before.revision)
      expect(await events()).toMatchObject([
        {
          eventType: 'board.access.changed',
          eventOutcome: 'success',
          targetId: id,
          targetType: 'board',
          afterValue: { access },
        },
      ])
    } finally {
      await writer.request('DELETE', `boards/${id}`, undefined, 204)
    }
  }
)

test(
  'API-R-216 a retried release publishes one quiet entry',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const workspace = await reader.get('workspace')
    const input = {
      key: `docs@${marker}`,
      workspaceId: workspace.id,
      title: marker,
      content: 'Improved filtering.',
      notify: false,
    }
    const rows = () =>
      supportDb()`SELECT id, notify_on_publish FROM changelog_entries WHERE title = ${marker}`
    await reader.refused('POST', 'changelog/releases', input, 'write:changelog', 'changelog.manage')
    expect(await rows()).toEqual([])
    const receipt = await writer.request('POST', 'changelog/releases', input)
    try {
      expect(await writer.request('POST', 'changelog/releases', input)).toEqual(receipt)
      expect(await reader.get(`changelog/${receipt.id}`)).toMatchObject({
        id: receipt.id,
        title: marker,
        content: input.content,
        publishedAt: receipt.publishedAt,
      })
      expect(await rows()).toEqual([{ id: uuid(receipt.id), notify_on_publish: false }])
    } finally {
      await writer.request('DELETE', `changelog/${receipt.id}`, undefined, 204)
    }
  }
)

test(
  'API-R-217 adding a workspace domain does not verify it',
  { tag: '@core' },
  async ({ rest: { reader, writer }, marker }) => {
    const name = `${marker}.example.org`
    const listed = async () =>
      (await reader.get('domains')).filter((row: Wire) => row.name === name)
    await reader.refused('POST', 'domains', { name }, 'write:settings', 'settings.manage')
    expect(await listed()).toEqual([])
    const added = await writer.request('POST', 'domains', { name })
    try {
      expect(added.name).toBe(name)
      expect(await reader.get(`domains/detail?name=${name}`)).toEqual(added)
      expect(await listed()).toEqual([{ name, verified: false }])
    } finally {
      await writer.request('DELETE', 'domains', { name })
    }
    expect(await listed()).toEqual([])
  }
)

test(
  'API-R-090 a dismissed suggestion moves out of the pending list',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const board = await writer.create('boards', { name: marker })
    try {
      const sourceTitle = `First ${marker}`
      const targetTitle = `Second ${marker}`
      const { id: sourcePostId } = await writer.create('posts', {
        boardId: board.id,
        title: sourceTitle,
      })
      const { id: targetPostId } = await writer.create('posts', {
        boardId: board.id,
        title: targetTitle,
      })
      const id = generateId('post_merge_sug')
      await supportDb()`INSERT INTO post_merge_suggestions
      (id,source_post_id,target_post_id,status,vector_score,fts_score,hybrid_score,llm_confidence,llm_reasoning)
      VALUES (${toUuid(id)},${uuid(sourcePostId)},${uuid(targetPostId)},'pending',0.9,0.8,0.85,0.9,'Same issue')`
      const pending = `suggestions?postId=${sourcePostId}&status=pending`
      const item = { id, sourcePostId, targetPostId, sourceTitle, targetTitle }
      const path = `suggestions/${id}/dismiss`
      await reader.refused('POST', path, undefined, 'write:feedback', 'suggestion.manage')
      expect(await reader.get(pending)).toMatchObject([{ ...item, status: 'pending' }])
      expect(await writer.request('POST', path)).toEqual({ id, dismissed: true })
      expect(await reader.get(pending)).toEqual([])
      expect(await reader.get(`suggestions?postId=${sourcePostId}&status=dismissed`)).toMatchObject(
        [{ ...item, status: 'dismissed' }]
      )
    } finally {
      await writer.request('DELETE', `boards/${board.id}`, undefined, 204)
    }
  }
)

test(
  'API-R-218 applying a reviewed article import twice creates one draft',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const { scopePrincipalId: authorId } = await writer.get('me')
    const digest = (key: string) =>
      createHash('sha256')
        .update(marker + key)
        .digest('hex')
    const { id: workspaceId } = await reader.get('workspace')
    const category = await writer.create('help-center/categories', { name: marker })
    try {
      const title = `Guide ${marker}`
      const content = 'Start by choosing a folder.'
      const input = {
        version: 1,
        kind: 'article',
        categoryId: category.id,
        authorId,
        workspaceId,
        account: digest('account'),
        sourceDigest: digest('source'),
        mappingDigest: digest('map'),
        excluded: { columns: 0, tables: 0, relatedRecords: 0, authorEmails: 0, voteTotals: 0 },
        records: [{ id: digest('record'), title, content, links: [] }],
      }
      const plan = await writer.request('POST', 'imports/plans', input)
      expect(plan).toMatchObject({
        kind: 'article',
        workspaceId,
        destination: { id: category.id, visibility: 'draft', authorId },
        totals: { rows: 1, create: 1, unchanged: 0 },
      })
      expect(await writer.get(`imports/plans/${plan.planId}`)).toEqual(plan)
      const rows = () =>
        supportDb()`SELECT id,published_at FROM kb_articles WHERE category_id = ${uuid(category.id)}`
      const apply = { planId: plan.planId, snapshot: plan.snapshot }
      await reader.refused('POST', 'imports/runs', apply, 'write:settings', 'settings.manage')
      expect(await rows()).toEqual([])
      const receipt = { runId: plan.planId, status: 'completed', summary: plan }
      for (let attempt = 0; attempt < 2; attempt++)
        expect(await writer.request('POST', 'imports/runs', apply)).toEqual(receipt)
      expect(await writer.get(`imports/runs/${plan.planId}`)).toEqual(receipt)
      const report = await writer.get(`imports/runs/${plan.planId}/report`)
      expect(report).toMatchObject({
        complete: true,
        matched: 1,
        records: [{ record: 1, action: 'created', match: 'matched' }],
      })
      const { targetId } = report.records[0]
      expect(await rows()).toEqual([{ id: uuid(targetId), published_at: null }])
      await reader.refused(
        'GET',
        `help-center/articles/${targetId}`,
        undefined,
        'write:article',
        'help_center.manage',
        "Requires the 'help_center.manage' permission to use an article that is not published to everyone"
      )
      expect(await writer.get(`help-center/articles/${targetId}`)).toMatchObject({
        id: targetId,
        title,
        content,
        publishedAt: null,
      })
    } finally {
      await writer.request('DELETE', `help-center/categories/${category.id}`, undefined, 204)
    }
  }
)
