import { fakeAi } from '../../support/fake-ai-client'
import { randomUUID } from 'node:crypto'
import { expect } from '../../support/fixtures'
import type { Wire } from '../../support/api-client'
import { supportDb } from '../../support/db'
import { snapshotSettings, restoreSettings } from '../../support/isolated-settings'
import {
  createPost,
  removeIntegration,
  seedIntegration,
  syncHash,
} from '../../product/integrations'
import { test } from '../../product/rest-journeys'
import { planLimits } from '../../utils/plan-limits'

const isolated = { tag: ['@core', '@isolated'] }

test(
  'API-R-219 a staged icon can be read back byte for byte',
  isolated,
  async ({ request, rest: { writer, reader }, marker }) => {
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    )
    const path = `assets/icon?fileName=${marker}.png`
    expect(await reader.get('assets/status')).toMatchObject({
      configured: true,
      stageHours: 24,
      imageTypes: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico'],
    })
    const staged = async () => {
      const [row] =
        await supportDb()`SELECT metadata::jsonb->'stagedUploads' AS staged FROM settings`
      return (row.staged ?? []).map((entry: Wire) => entry.key)
    }
    const before = await staged()
    await reader.refused('POST', path, image, 'write:settings', 'settings.manage')
    expect(await staged()).toEqual(before)
    const asset = await writer.request('POST', path, image, 201)
    expect(asset).toEqual({
      key: expect.stringMatching(/^logos\/.+\.png$/),
      url: `/api/storage/${asset.key}`,
      size: image.length,
      contentType: 'image/png',
      staged: true,
    })
    expect((await staged()).filter((key: string) => !before.includes(key))).toEqual([asset.key])
    const downloaded = await request.get(asset.url)
    expect(downloaded.status()).toBe(200)
    expect(await downloaded.body()).toEqual(image)
  }
)

test(
  'API-R-220 roadmap order includes every roadmap once',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const ids = async () => (await reader.get('roadmaps')).map((row: Wire) => row.id)
    const original = await ids()
    const created: string[] = []
    try {
      for (const suffix of ['north', 'south']) {
        const name = `${marker}-${suffix}`
        created.push((await writer.create('roadmaps', { name, slug: name })).id)
      }
      const before = await ids()
      const roadmapIds = [created[1], ...original, created[0]]
      expect(before).not.toEqual(roadmapIds)
      await reader.refused(
        'PUT',
        'roadmaps/order',
        { roadmapIds },
        'write:feedback',
        'roadmap.manage'
      )
      expect(await ids()).toEqual(before)
      expect(await writer.request('PUT', 'roadmaps/order', { roadmapIds })).toEqual({ roadmapIds })
      expect(await ids()).toEqual(roadmapIds)
    } finally {
      for (const id of created) await writer.request('DELETE', `roadmaps/${id}`, undefined, 204)
      if (original.length) await writer.request('PUT', 'roadmaps/order', { roadmapIds: original })
    }
  }
)

test(
  'API-R-221 stored Messenger translations appear in the language list',
  isolated,
  async ({ rest: { writer, reader } }) => {
    const path = 'widget/configuration'
    const snapshot = await snapshotSettings(['widget_config'])
    const before = await reader.get('languages/messenger')
    const widget = await reader.get(path)
    const language = 'fr'
    expect(before.defaultLanguage).toBe('en')
    expect(before.extra).not.toContain(language)
    const translation = { welcomeMessage: 'Bienvenue' }
    const input = {
      revision: widget.revision,
      translations: { ...widget.value.translations, [language]: translation },
    }
    await reader.refused(
      'POST',
      'languages/messenger',
      { language, texts: { welcomeMessage: 'Welcome' } },
      'write:settings',
      'settings.manage'
    )
    expect(await reader.get('languages/messenger')).toEqual(before)
    try {
      await writer.request('PATCH', path, input)
      expect(await reader.get('languages/messenger')).toEqual({
        ...before,
        extra: [...before.extra, language],
      })
      expect((await reader.get(path)).value.translations[language]).toEqual(translation)
    } finally {
      await restoreSettings(snapshot)
    }
  }
)

test(
  'API-R-222 pausing an integration exposes no provider credentials',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const integration = await seedIntegration('jira', { accessToken: marker })
    try {
      const path = `integrations/${integration.id}`
      const before = await reader.get(path)
      expect(before).toMatchObject({
        id: integration.id,
        status: 'active',
        provider: integration.type,
      })
      expect(JSON.stringify(before)).not.toContain(marker)
      const change = { revision: before.revision, enabled: false }
      await reader.refused('PATCH', path, change, 'write:feedback', 'integration.manage')
      expect(await reader.get(path)).toEqual(before)
      const saved = await writer.request('PATCH', path, change)
      expect(saved.status).toBe('paused')
      expect(JSON.stringify(saved)).not.toContain(marker)
      expect(await reader.get(path)).toEqual(saved)
      expect(
        (await reader.get('integrations')).filter((row: Wire) => row.id === integration.id)
      ).toEqual([
        {
          id: integration.id,
          status: 'paused',
          provider: integration.type,
          connectedAt: integration.connectedAt.toISOString(),
        },
      ])
    } finally {
      await removeIntegration(integration)
    }
  }
)

test(
  'API-R-223 retrying a sync cancellation records one action',
  isolated,
  async ({ rest: { reader, writer }, people, marker }) => {
    const integration = await seedIntegration('jira', { statusSyncEnabled: true, channelId: 'ENG' })
    try {
      const post = await createPost(marker, people.people.admin.principalId)
      const id = randomUUID()
      const installation = `${integration.id}:${integration.connectedAt.toISOString()}`
      const destination = { scope: {}, target: syncHash({ channelId: 'ENG' }) }
      await supportDb()`INSERT INTO integration_sync_operations
        (id,operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state,version,error_code)
        VALUES (${id},${'sync:' + syncHash({ id })},${integration.id},${installation},'jira','outbound','status','post',
        ${post.id},${supportDb().json(destination)},${syncHash(destination)},'conflict',1,'review_required')`
      const path = `integration-sync/${id}`
      const actions = () =>
        supportDb()`SELECT id,action FROM integration_sync_actions WHERE operation_id = ${id}`
      const change = { revision: 1, actionId: randomUUID(), action: 'cancel' }
      await reader.refused(
        'POST',
        path + '/recover',
        change,
        'write:feedback',
        'integration.manage'
      )
      expect(await actions()).toEqual([])
      const attention = () => reader.get('integration-sync?provider=jira&filter=attention')
      expect(await attention()).toMatchObject([
        { id, sourceTitle: `Post ${marker}`, state: 'conflict', revision: 1, actions: [] },
      ])
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await writer.request('POST', path + '/recover', change)).toEqual({ success: true })
      }
      expect(await actions()).toEqual([{ id: change.actionId, action: 'cancel' }])
      expect((await reader.get(path)).item).toMatchObject({
        id,
        state: 'cancelled',
        revision: 2,
        actions: [],
      })
      expect(await attention()).toEqual([])
    } finally {
      await removeIntegration(integration)
    }
  }
)

test.describe('Local plan limits', () => {
  test.use({ billing: true, ownAccount: true })
  for (const [title, area, scope, permission] of [
    [
      'API-R-224 a billing grant chooses the board to keep',
      'billing',
      'write:billing',
      'billing.manage',
    ],
    [
      'API-R-225 a workspace administrator chooses the board to keep',
      'workspace',
      'write:settings',
      'settings.manage',
    ],
  ] as const) {
    test(title, isolated, async ({ rest: { reader, writer }, newTeammate, marker }) => {
      test.setTimeout(60_000)
      const mate = await newTeammate({ roleKey: 'contributor' })
      const baseline = planLimits.begin(mate.email)
      try {
        const a = planLimits.board(`First ${marker}`)
        const b = planLimits.board(`Second ${marker}`)
        planLimits.lapse({ ...baseline, boards: 1 })
        const path = `${area}/limits`
        const choice = async () =>
          (await reader.get(path)).choices.find((item: Wire) => item.key === 'board')
        const before = await choice()
        expect(before.cap).toBe(1)
        const boardId = before.selectedIds.includes(a.id) ? b.id : a.id
        const data = { boardId, revision: before.revision }
        await reader.refused('PUT', path + '/board', data, scope, permission)
        expect(await choice()).toEqual(before)
        expect(await writer.request('PUT', path + '/board', data)).toEqual({ ok: true })
        expect((await choice()).selectedIds).toEqual([boardId])
        expect(planLimits.state().state?.keptBoardId).toBe(boardId)
      } finally {
        planLimits.end()
      }
    })
  }
})

test(
  'API-R-236 a Messenger translation stays a draft until saved',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const path = 'languages/messenger'
    const widget = 'widget/configuration'
    const language = 'fr'
    const text = `Welcome ${marker}`
    const data = { language, texts: { welcomeMessage: text } }
    const snapshot = await snapshotSettings([
      'language_config',
      'help_center_config',
      'widget_config',
    ])
    try {
      const settings = await writer.get('settings/languages')
      expect(settings.value.extraLanguages).not.toContain(language)
      const applied = await writer.patchArea(
        'languages',
        { extraLanguages: [language] },
        settings.revision
      )
      expect(applied.status).toBe('applied')
      expect((await reader.get('languages')).languages).toMatchObject([{ language, held: false }])
      const initial = await reader.get(widget)
      expect(await reader.get(path)).toEqual({
        defaultLanguage: 'en',
        extra: [language],
        canTranslate: true,
        held: [],
      })
      await fakeAi.script({ marker, json: { welcomeMessage: '  Bonjour  ' } })
      try {
        await reader.refused('POST', path, data, 'write:settings', 'settings.manage')
        expect(await fakeAi.requests({ contains: marker })).toEqual([])
        const draft = await writer.request('POST', path, data)
        expect(draft).toEqual({ kind: 'draft', texts: { welcomeMessage: 'Bonjour' } })
        expect(await fakeAi.requests({ contains: marker })).toHaveLength(1)
        expect(await reader.get(widget)).toEqual(initial)
        await writer.request('PATCH', widget, {
          revision: initial.revision,
          translations: { fr: draft.texts },
        })
        expect((await reader.get(widget)).value.translations).toEqual({
          fr: { welcomeMessage: 'Bonjour' },
        })
      } finally {
        await fakeAi.clear(marker)
      }
    } finally {
      await restoreSettings(snapshot)
    }
  }
)
