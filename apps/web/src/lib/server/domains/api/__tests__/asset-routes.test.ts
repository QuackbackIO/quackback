/** Run the handlers, API key gate, body reader, media policy and key generator.
 * Stub the key lookup, storage calls and mutations. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { MAX_FILE_SIZE } from '@/lib/server/storage/s3'
import { requestBodyLimit, withRequestBodyLimit } from '@/lib/server/request-body-limit'
import { FONT_FORMATS } from '@/lib/shared/theme/font-uploads'
import { Route as status } from '@/routes/api/v1/assets/status'
import { Route as profile } from '@/routes/api/v1/profile/index'
import { Route as avatar } from '@/routes/api/v1/profile/avatar'
import { Route as notifications } from '@/routes/api/v1/notifications/index'
import { Route as icon } from '@/routes/api/v1/assets/icon'
import { Route as header } from '@/routes/api/v1/assets/header-logo'
import { Route as favicon } from '@/routes/api/v1/assets/favicon'
import { Route as agent } from '@/routes/api/v1/assets/agent-avatar'
import { Route as post } from '@/routes/api/v1/assets/post-image'
import { Route as article } from '@/routes/api/v1/assets/article-image'
import { Route as changelog } from '@/routes/api/v1/assets/changelog-image'
import { Route as font } from '@/routes/api/v1/assets/font'

import { Route as oneRead } from '@/routes/api/v1/notifications/$notificationId.read'
import { Route as oneArchive } from '@/routes/api/v1/notifications/$notificationId.archive'
import { Route as allRead } from '@/routes/api/v1/notifications/read'
import { Route as allArchive } from '@/routes/api/v1/notifications/archive'
import { Route as unread } from '@/routes/api/v1/notifications/unread'
import { Route as prefs } from '@/routes/api/v1/notifications/preferences'
import { Route as hero } from '@/routes/api/v1/widget/hero'

const stub = vi.hoisted(() => ({
  key: vi.fn(),
  authority: vi.fn(),
  usable: vi.fn(),
  put: vi.fn(),
  stage: vi.fn(),
  saveAvatar: vi.fn(),
  notifications: vi.fn(),
  profile: vi.fn(),
  profileRow: vi.fn(),
  updateProfile: vi.fn(),
  markRead: vi.fn(),
  archive: vi.fn(),
  markAllRead: vi.fn(),
  archiveRead: vi.fn(),
  unread: vi.fn(),
  preferences: vi.fn(),
  setPreferences: vi.fn(),
  saveHero: vi.fn(),
  deleteHero: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: stub.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: stub.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../account', () => stub)
vi.mock('../../principals/own-avatar', () => ({ changeOwnAvatar: stub.saveAvatar }))
vi.mock('../../settings/settings.widget', () => ({
  saveWidgetHeroImageKey: stub.saveHero,
  deleteWidgetHeroImage: stub.deleteHero,
}))
vi.mock('@/lib/server/storage/s3', async (original) => ({
  ...(await original<typeof import('@/lib/server/storage/s3')>()),
  isS3Usable: stub.usable,
  uploadObject: stub.put,
}))
vi.mock('../../settings/settings.staged-uploads', async (original) => ({
  ...(await original<typeof import('../../settings/settings.staged-uploads')>()),
  recordStagedUpload: stub.stage,
}))

const userId = createId('user')
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64'
)
const logo =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
type Handler = (event: {
  request: Request
  params: { notificationId: string }
}) => Promise<Response>
async function call(
  route: unknown,
  scopes: readonly ApiKeyScope[],
  held: readonly PermissionKey[],
  file?: string,
  body: BodyInit = new Uint8Array(png),
  method = file ? 'POST' : 'GET'
) {
  const auth = personalContext([...scopes], ...held)
  stub.key.mockResolvedValueOnce(auth.apiKey)
  stub.authority.mockResolvedValueOnce(auth)
  const url = new URL('https://workspace.example.org/api/v1/example')
  if (file) url.searchParams.set('fileName', file)
  const request = new Request(url, {
    method,
    headers: {
      authorization: 'Bearer synthetic',
      ...(!file && method === 'PATCH' ? { 'content-type': 'application/json' } : {}),
    },
    ...(file || method === 'PATCH' ? { body } : {}),
  })
  const handlers = (route as { options: { server: { handlers: Record<string, Handler> } } }).options
    .server.handlers
  return handlers[method]!({ request, params: { notificationId: createId('notification') } })
}
beforeEach(() => {
  vi.resetAllMocks()
  stub.usable.mockReturnValue(true)
  stub.put.mockResolvedValue('https://cdn.example.org/asset')
  stub.profileRow.mockResolvedValue({ userId })
  stub.notifications.mockResolvedValue({ data: [], pagination: { hasMore: false, cursor: null } })
  stub.profile.mockResolvedValue({ name: 'Viewer' })
})

describe('personal reads and storage configuration', () => {
  for (const [name, route, read] of [
    ['notifications', notifications, stub.notifications],
    ['profile', profile, stub.profile],
  ] as const) {
    it(name + ' requires read:account before looking up data', async () => {
      expect((await call(route, ['read:settings'], [P.SETTINGS_MANAGE])).status).toBe(403)
      expect(read).not.toHaveBeenCalled()
      expect((await call(route, ['read:account'], [])).status).toBe(200)
      expect(read).toHaveBeenCalledOnce()
    })
  }
  it('returns storage configuration only to settings managers with settings read scope', async () => {
    expect((await call(status, ['read:settings'], [P.POST_VIEW_PRIVATE])).status).toBe(403)
    expect((await call(status, ['read:feedback'], [P.SETTINGS_MANAGE])).status).toBe(403)
    expect(stub.usable).not.toHaveBeenCalled()
    const response = await call(status, ['read:settings'], [P.SETTINGS_MANAGE])
    expect(response.status).toBe(200)
    const { data } = await response.json()
    expect(data).toMatchObject({ configured: true, maxHeaderSvgBytes: 512 * 1024 })
    for (const path of [
      'assets/icon',
      'assets/favicon',
      'assets/agent-avatar',
      'assets/header-logo',
      'assets/article-image',
      'assets/changelog-image',
      'assets/post-image',
      'profile/avatar',
      'widget/hero',
    ]) {
      const cap = requestBodyLimit('/api/v1/' + path)
      expect(data.maxImageBytes, path).toBe(Math.min(MAX_FILE_SIZE, cap))
    }
    for (const [ext, font] of Object.entries(FONT_FORMATS)) {
      expect(data.fonts[ext]).toEqual({
        ...font,
        maxBytes: Math.min(font.maxBytes, requestBodyLimit('/api/v1/assets/font')),
      })
    }
  })
})
const accountRoutes = [
  [unread, 'GET', 'unread'],
  [prefs, 'GET', 'preferences'],
  [prefs, 'PATCH', 'setPreferences', { emailMuted: true }],
  [profile, 'PATCH', 'updateProfile', { name: 'New Name' }],
  [allArchive, 'POST', 'archiveRead'],
  [allRead, 'POST', 'markAllRead'],
  [oneRead, 'POST', 'markRead'],
  [oneArchive, 'POST', 'archive'],
] as const
for (const [route, method, name, data] of accountRoutes) {
  it(name + ' requires the matching account scope', async () => {
    stub[name].mockResolvedValue({ saved: true })
    const read = method === 'GET'
    const request = (scope: ApiKeyScope) =>
      call(route, [scope], [P.SETTINGS_MANAGE], undefined, JSON.stringify(data), method)
    expect((await request(read ? 'read:settings' : 'read:account')).status).toBe(403)
    expect(stub[name]).not.toHaveBeenCalled()
    expect((await request(read ? 'read:account' : 'write:account')).status).toBe(200)
    expect(stub[name]).toHaveBeenCalledOnce()
  })
}

const uploads = [
  [icon, 'logos', P.SETTINGS_MANAGE, ['write:settings'], true],
  [favicon, 'favicons', P.SETTINGS_MANAGE, ['write:settings'], true],
  [header, 'header-logos', P.SETTINGS_BRANDING, ['write:settings'], true],
  [agent, 'assistant-avatars', P.AI_CUSTOMER_MANAGE, ['write:feedback', 'write:settings'], false],
  [post, 'post-images', P.POST_CREATE, ['write:feedback'], false],
  [article, 'help-center', P.HELP_CENTER_MANAGE, ['write:article'], false],
  [changelog, 'changelog-images', P.CHANGELOG_MANAGE, ['write:changelog'], false],
] as const
for (const [route, folder, permission, grants, staged] of uploads) {
  describe('uploading to ' + folder, () => {
    it('requires the role permission and each key scope', async () => {
      expect((await call(route, grants, [], 'image.png')).status).toBe(403)
      for (const scope of grants) {
        expect(
          (
            await call(
              route,
              grants.filter((s) => s !== scope),
              [permission],
              'image.png'
            )
          ).status
        ).toBe(403)
      }
      expect(stub.put).not.toHaveBeenCalled()
      expect(stub.stage).not.toHaveBeenCalled()
    })
    it('chooses the destination and stages only assets awaiting publication', async () => {
      const response = await call(route, grants, [permission], 'private-project-name.png')
      expect(response.status).toBe(201)
      const key = stub.put.mock.calls[0]![0] as string
      expect(key.startsWith(folder + '/')).toBe(true)
      expect(key).not.toContain('private-project-name')
      expect(key.endsWith('asset.png')).toBe(true)
      expect(await response.json()).toMatchObject({
        data: { key, staged, contentType: 'image/png', size: png.length },
      })
      if (staged) {
        expect(stub.stage).toHaveBeenCalledWith(key)
        expect(stub.stage.mock.invocationCallOrder[0]!).toBeLessThan(
          stub.put.mock.invocationCallOrder[0]!
        )
      } else expect(stub.stage).not.toHaveBeenCalled()
    })
    if (route !== header)
      it('requires a raster image at the REST boundary', async () => {
        const response = await call(route, grants, [permission], 'mark.svg', logo)
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ error: { code: 'ASSET_FILE_TYPE' } })
        expect(stub.usable).not.toHaveBeenCalled()
        expect(stub.put).not.toHaveBeenCalled()
      })
  })
}
describe('media policy', () => {
  it('applies and clears the workspace hero with settings authority', async () => {
    const write = ['write:settings'] as const
    const manage = [P.SETTINGS_MANAGE]
    expect((await call(hero, write, [], 'hero.png')).status).toBe(403)
    expect(stub.put).not.toHaveBeenCalled()
    expect((await call(hero, write, manage, 'hero.png')).status).toBe(201)
    const key = stub.put.mock.calls[0]![0] as string
    expect(key.startsWith('widget-hero/')).toBe(true)
    expect(stub.saveHero).toHaveBeenCalledWith(key)
    expect(
      (await call(hero, ['read:settings'], manage, undefined, undefined, 'DELETE')).status
    ).toBe(403)
    expect(stub.deleteHero).not.toHaveBeenCalled()
    expect((await call(hero, write, manage, undefined, undefined, 'DELETE')).status).toBe(200)
    expect(stub.deleteHero).toHaveBeenCalledOnce()
  })
  it('accepts a font signature with branding access and stages the new key', async () => {
    const body = 'wOF2' + 'x'.repeat(44)
    expect(
      (await call(font, ['write:settings'], [P.SETTINGS_MANAGE], 'sample.woff2', body)).status
    ).toBe(403)
    expect(stub.stage).not.toHaveBeenCalled()
    expect(
      (await call(font, ['write:settings'], [P.SETTINGS_BRANDING], 'sample.woff2', body)).status
    ).toBe(201)
    const key = stub.put.mock.calls[0]![0] as string
    expect(key.startsWith('fonts/')).toBe(true)
    expect(key.endsWith('asset.woff2')).toBe(true)
    expect(stub.stage).toHaveBeenCalledWith(key)
  })
  it('can remove the current avatar without uploading a file', async () => {
    expect((await call(avatar, ['read:account'], [], undefined, undefined, 'DELETE')).status).toBe(
      403
    )
    expect(stub.saveAvatar).not.toHaveBeenCalled()
    expect((await call(avatar, ['write:account'], [], undefined, undefined, 'DELETE')).status).toBe(
      200
    )
    expect(stub.saveAvatar).toHaveBeenCalledWith(userId, null)
    expect(stub.put).not.toHaveBeenCalled()
  })
  it('stores the avatar under the signed-in user and applies only that key', async () => {
    expect((await call(avatar, ['write:settings'], [P.SETTINGS_MANAGE], 'avatar.png')).status).toBe(
      403
    )
    expect(stub.profileRow).not.toHaveBeenCalled()
    expect((await call(avatar, ['write:account'], [], 'avatar.png')).status).toBe(201)
    const key = stub.put.mock.calls[0]![0] as string
    expect(key.startsWith('avatars/' + userId + '/')).toBe(true)
    expect(stub.saveAvatar).toHaveBeenCalledWith(userId, key)
    expect(stub.stage).not.toHaveBeenCalled()
  })
  it('accepts a header SVG and rejects it as a font', async () => {
    const grants = ['write:settings'] as const
    const held = [P.SETTINGS_BRANDING]
    expect((await call(font, grants, held, 'logo.svg', logo)).status).toBe(400)
    expect((await call(header, grants, held, 'logo.svg', logo)).status).toBe(201)
    expect(stub.put).toHaveBeenCalledOnce()
    expect(stub.put.mock.calls[0]![2]).toBe('image/svg+xml')
  })
  it('the request limit allows the advertised image size and refuses one extra byte', async () => {
    const { data } = await (await call(status, ['read:settings'], [P.SETTINGS_MANAGE])).json()
    for (const declared of [false, true]) {
      const handle = vi.fn(async () => new Response(null, { status: 204 }))
      for (const extra of [0, 1]) {
        const size = data.maxImageBytes + extra
        const request = new Request(
          'https://workspace.example.org/api/v1/assets/icon?fileName=image.png',
          {
            method: 'POST',
            headers: declared ? { 'Content-Length': String(size) } : {},
            body: new Uint8Array(size),
          }
        )
        const response = await withRequestBodyLimit(request, handle)
        expect(response.status).toBe(extra ? 413 : 204)
      }
      expect(handle).toHaveBeenCalledOnce()
    }
  })
  it('the handler also refuses images above the storage limit before staging', async () => {
    for (const [name, limit] of [
      ['header.svg', 512 * 1024],
      ['image.png', MAX_FILE_SIZE],
    ] as const) {
      const response = await call(
        header,
        ['write:settings'],
        [P.SETTINGS_BRANDING],
        name,
        new Uint8Array(limit + 1)
      )
      expect(response.status).toBe(413)
      expect(await response.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } })
    }
    expect(stub.put).not.toHaveBeenCalled()
    expect(stub.stage).not.toHaveBeenCalled()
  })
  it('does not stage malformed, empty or unconfigured uploads', async () => {
    for (const body of ['not a png', '']) {
      expect(
        (await call(icon, ['write:settings'], [P.SETTINGS_MANAGE], 'logo.png', body)).status
      ).toBe(400)
    }
    stub.usable.mockReturnValue(false)
    expect((await call(icon, ['write:settings'], [P.SETTINGS_MANAGE], 'logo.png')).status).toBe(503)
    expect(stub.put).not.toHaveBeenCalled()
    expect(stub.stage).not.toHaveBeenCalled()
  })
})
