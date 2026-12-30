import { createHash } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { seedLead } from '../../product/people'
import { fakeOidc } from '../../support/fake-oidc-client'
import { snapshotSettings, restoreSettings } from '../../support/isolated-settings'
import { fromUuid } from '@quackback/ids'
import { expect } from '../../support/fixtures'
import { checkSecrets, test } from '../../product/rest-journeys'
import { supportDb } from '../../support/db'
import { mailTo, waitForMail } from '../../support/mailpit'
import { expectJson, type Wire } from '../../support/api-client'

const isolated = { tag: ['@core', '@isolated'] }

test(
  'API-R-191 an export of the current workspace finishes once',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    test.setTimeout(90_000)
    const leads = [1, 2].map((n) => ({
      name: `Lead ${n} ${marker}`,
      contactEmail: `${marker}-${n}@visitors.example`,
    }))
    for (const lead of leads) await seedLead(marker, lead)
    const [row] = await supportDb()`SELECT id, name, slug FROM settings`
    const workspaceId = fromUuid('workspace', row.id)
    expect(await reader.get('workspace')).toMatchObject({
      id: workspaceId,
      name: row.name,
      slug: row.slug,
      cloud: false,
    })
    const before = await reader.get('exports')
    await reader.refused('POST', 'exports', { workspaceId }, 'write:exports')
    expect(await reader.get('exports')).toEqual(before)
    const run = await writer.create('exports', { workspaceId })
    expect(run).toMatchObject({
      status: 'pending',
      fileName: `quackback-export-${row.slug}-${run.createdAt.slice(0, 10)}.zip`,
      finishedAt: null,
    })
    const path = `exports/${run.id}`
    await expect
      .poll(async () => (await reader.get(path)).status, { timeout: 60_000 })
      .toBe('completed')
    const done = await reader.get(path)
    expect(done).toEqual({
      ...run,
      status: 'completed',
      finishedAt: expect.any(String),
      expiresAt: expect.any(String),
      sizeBytes: expect.any(Number),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      entityCounts: expect.any(Object),
    })
    const download = await reader.send('GET', path + '/download')
    expect(download.status()).toBe(200)
    expect(download.headers()).toMatchObject({
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="quackback-${run.id}.zip"`,
      'cache-control': 'private, no-store',
    })
    const zip = await download.body()
    expect(zip.length).toBe(done.sizeBytes)
    expect(createHash('sha256').update(zip).digest('hex')).toBe(done.sha256)
    const files = unzipSync(zip)
    for (const file of Object.values(files)) checkSecrets(strFromU8(file))
    expect(JSON.parse(strFromU8(files['manifest.json']))).toMatchObject({
      format_version: 1,
      workspace_slug: row.slug,
      entities: done.entityCounts,
    })
    const people = strFromU8(files['users.csv'])
      .split('\n')
      .filter((line) => line.includes(marker))
    expect(people).toHaveLength(2)
    expect(people.map((line) => line.split(',').slice(0, 4).join(',')).sort()).toEqual(
      leads.map(({ name, contactEmail }) => `"${name}","${contactEmail}",false,lead`)
    )
    expect((await reader.get('exports')).filter((entry: Wire) => entry.id === run.id)).toEqual([
      done,
    ])
  }
)

test(
  'API-R-192 a team invitation reserves one seat until canceled',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const email = `${marker}@members.example`
    const seats = await reader.get('members/seats')
    const roster = async () =>
      (await reader.get('invitations')).filter((row: Wire) => row.email === email)
    await reader.refused('POST', 'invitations', { email }, 'write:access', 'member.manage')
    expect(await roster()).toEqual([])
    expect(await reader.get('members/seats')).toEqual(seats)
    const { invitationId, emailSent } = await writer.create('invitations', { email })
    try {
      expect(emailSent).toBe(true)
      expect(await roster()).toMatchObject([{ id: invitationId, email, role: 'member' }])
      expect(await reader.get('members/seats')).toEqual({
        ...seats,
        pendingInvites: seats.pendingInvites + 1,
        used: seats.used + 1,
        available: seats.available === null ? null : seats.available - 1,
      })
      expect((await waitForMail({ to: email })).HTML).toContain('Accept invitation')
      expect(await mailTo(email)).toHaveLength(1)
    } finally {
      await writer.remove(`invitations/${invitationId}`)
    }
    expect(await roster()).toEqual([])
    expect(await reader.get('members/seats')).toEqual(seats)
  }
)

test(
  'API-R-193 a portal invitation sends one email without taking a team seat',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const email = `${marker}@visitors.example`
    const path = 'portal/invitations'
    const seats = await reader.get('members/seats')
    const pending = async () =>
      (await reader.get(path + '?status=pending')).filter((row: Wire) => row.email === email)
    const input = { emails: [email], message: `Welcome ${marker}` }
    await reader.refused('POST', path, input, 'write:settings', 'settings.manage')
    expect(await pending()).toEqual([])
    const { results } = await writer.request('POST', path, input)
    const id = results[0].inviteId
    try {
      expect(results).toEqual([{ email, ok: true, inviteId: id, emailSent: true }])
      expect(await pending()).toMatchObject([{ id, email, status: 'pending' }])
      expect((await waitForMail({ to: email })).HTML).toContain(input.message)
      expect(await mailTo(email)).toHaveLength(1)
      expect(await reader.get('members/seats')).toEqual(seats)
    } finally {
      await writer.remove(`${path}/${id}`)
    }
    expect(await pending()).toEqual([])
  }
)

for (const [title, path, field, permission] of [
  [
    'API-R-194 sign-in policy controls open signup',
    'identity/methods',
    'openSignup',
    'auth.manage',
  ],
  [
    'API-R-195 portal access controls anonymous feedback',
    'portal/access',
    'allowAnonymous',
    'settings.manage',
  ],
  [
    'API-R-196 developer settings control dynamic registration',
    'developers',
    'oauthDynamicClientRegistrationEnabled',
    'settings.manage',
  ],
] as const) {
  test(title, isolated, async ({ rest: { reader, writer } }) => {
    const before = await reader.get(path)
    expect(typeof before[field]).toBe('boolean')
    const change = { [field]: !before[field], revision: before.revision }
    await reader.refused(
      'PATCH',
      path,
      change,
      permission === 'auth.manage' ? 'write:access' : 'write:settings',
      permission
    )
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PATCH', path, change)
      const after = await reader.get(path)
      expect(after[field]).toBe(!before[field])
      if (before.revision) expect(after.revision).not.toBe(before.revision)
    } finally {
      await writer.request('PATCH', path, {
        [field]: before[field],
        revision: (await reader.get(path)).revision,
      })
    }
    expect(await reader.get(path)).toEqual(before)
  })
}

test(
  'API-R-197 the default moderation policy holds anonymous posts and links',
  isolated,
  async ({ rest: { writer, reader } }) => {
    const path = 'moderation/default'
    const before = await reader.get(path)
    const change = {
      requireApproval: 'anonymous',
      holdImages: false,
      holdLinks: true,
      emailDecisions: false,
    }
    expect(before.moderationDefault).not.toEqual(change)
    await reader.refused('PUT', path, change, 'write:feedback', 'settings.moderation')
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PUT', path, change)
      expect(await reader.get(path)).toEqual({ moderationDefault: change })
    } finally {
      await writer.request('PUT', path, before.moderationDefault)
    }
  }
)

test(
  'API-R-198 a widget position change needs the current revision',
  isolated,
  async ({ rest: { writer, reader } }) => {
    const snapshot = await snapshotSettings(['widget_config'])
    const path = 'widget/configuration'
    const before = await reader.get(path)
    const position = before.value.position === 'bottom-right' ? 'bottom-left' : 'bottom-right'
    const change = { position, revision: before.revision }
    await reader.refused('PATCH', path, change, 'write:settings', 'settings.manage')
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PATCH', path, change)
      const saved = await reader.get(path)
      expect(saved.value).toEqual({ ...before.value, position })
      expect(saved.revision).not.toBe(before.revision)
      const stale = await writer.send('PATCH', path, {
        revision: before.revision,
        position: position === 'bottom-left' ? 'bottom-right' : 'bottom-left',
      })
      expect((await expectJson(stale, 409)).error).toEqual({
        code: 'STALE_REVIEW',
        message: 'The widget or its languages changed. Read its current settings and try again.',
      })
      expect(await reader.get(path)).toEqual(saved)
    } finally {
      await restoreSettings(snapshot)
    }
  }
)

test(
  'API-R-199 email spam rules normalize and deduplicate trusted senders',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const path = 'settings/email/spam-filter'
    const before = await reader.get(path)
    const address = `${marker}@support.example`
    const change = { trustedSenders: [address, address.toUpperCase()], revision: before.revision }
    await reader.refused('PUT', path, change, 'write:settings', 'settings.manage')
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PUT', path, change)
      const saved = await reader.get(path)
      expect(saved).toMatchObject({ trustedSenders: [address], aiClassifier: before.aiClassifier })
      expect(saved.revision).not.toBe(before.revision)
    } finally {
      await writer.request('PUT', path, { ...before, revision: (await reader.get(path)).revision })
    }
    expect(await reader.get(path)).toEqual(before)
  }
)

test(
  'API-R-231 configuring sign-in reports readiness without returning the client secret',
  isolated,
  async ({ rest: { writer, reader }, marker }) => {
    const path = 'identity/providers'
    const provider = {
      registrationId: 'oidc_' + marker.replaceAll('-', ''),
      label: marker,
      clientId: `client-${marker}`,
      kind: 'other',
      discoveryUrl: fakeOidc.tenant(marker).discoveryUrl,
      enabled: false,
    }
    const clientSecret = `private-${marker}`
    const row = await writer.request('PUT', path, provider)
    const item = `${path}/${row.id}`
    try {
      expect(row).toMatchObject({ ...provider, configured: false })
      await reader.refused(
        'PUT',
        item + '/credentials',
        { clientSecret },
        'write:access',
        'auth.manage'
      )
      expect(await reader.get(item)).toEqual({ ...row, linkedIdentities: 0 })
      expect(await writer.request('PUT', item + '/credentials', { clientSecret })).toEqual({
        success: true,
      })
      const saved = await reader.get(item)
      expect(saved).toMatchObject({ ...provider, configured: true, linkedIdentities: 0 })
      const list = await reader.get(path)
      expect(JSON.stringify([list, saved]).includes(clientSecret)).toBe(false)
      expect(
        list.filter((entry: Wire) => entry.registrationId === provider.registrationId)
      ).toMatchObject([{ id: row.id, configured: true }])
    } finally {
      await writer.remove(item)
    }
  }
)

for (const [title, path, permission, field] of [
  [
    'API-R-232 agent handoff changes once at the reviewed revision',
    'ai/agent',
    'ai.customer.manage',
    'handoff',
  ],
  [
    'API-R-233 Copilot answers change once at the reviewed revision',
    'ai/copilot',
    'ai.teammate.manage',
    'qa',
  ],
] as const) {
  test(title, isolated, async ({ rest: { reader, writer } }) => {
    const before = await reader.get(path)
    const current = field === 'qa' ? before.capabilities.qa : before.handoff
    expect(typeof current).toBe('boolean')
    const change = { expectedRevision: before.revision, [field]: !current }
    await reader.refused('PATCH', path, change, 'write:feedback', permission)
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PATCH', path, change)
      const patch =
        field === 'qa'
          ? { capabilities: { ...before.capabilities, qa: !current } }
          : { handoff: !current }
      expect(await reader.get(path)).toEqual({ ...before, ...patch, revision: before.revision + 1 })
    } finally {
      await writer.request('PATCH', path, {
        expectedRevision: (await reader.get(path)).revision,
        [field]: current,
      })
    }
    expect(await reader.get(path)).toEqual({ ...before, revision: before.revision + 2 })
  })
}
