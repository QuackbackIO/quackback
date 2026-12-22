import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { Route as help } from '@/routes/api/v1/languages/help-center'
import { Route as messenger } from '@/routes/api/v1/languages/messenger'
import { Route as preview } from '@/routes/api/v1/languages/preview'
import { Route as languages } from '@/routes/api/v1/languages/index'
import { Route as widget } from '@/routes/api/v1/widget/configuration'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
const service = vi.hoisted(() => ({
  helpLanguages: vi.fn(),
  messengerLanguages: vi.fn(),
  previewDefaultLanguage: vi.fn(),
  languageSummary: vi.fn(),
  translateHelp: vi.fn(),
  translateMessenger: vi.fn(),
  getWidget: vi.fn(),
  changeWidget: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: lookup.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: lookup.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../localization', () => service)

const revision = 'a'.repeat(64)
const helpText = { language: 'fr', texts: { homepageTitle: 'Guides' } }
const greeting = { language: 'fr', texts: { welcomeMessage: 'Hi' } }
const routes = [
  [languages, 'GET', 'languageSummary', 'read:settings', P.SETTINGS_MANAGE],
  [preview, 'GET', 'previewDefaultLanguage', 'read:settings', P.SETTINGS_MANAGE],
  [widget, 'GET', 'getWidget', 'read:settings', P.SETTINGS_MANAGE],
  [
    widget,
    'PATCH',
    'changeWidget',
    'write:settings',
    P.SETTINGS_MANAGE,
    { revision, defaultBoard: 'requests' },
  ],
  [messenger, 'GET', 'messengerLanguages', 'read:settings', P.SETTINGS_MANAGE],
  [messenger, 'POST', 'translateMessenger', 'write:settings', P.SETTINGS_MANAGE, greeting],
  [help, 'GET', 'helpLanguages', 'read:article', P.HELP_CENTER_MANAGE],
  [help, 'POST', 'translateHelp', 'write:article', P.HELP_CENTER_MANAGE, helpText],
] as const
type Handler = (event: { request: Request }) => Promise<Response>
beforeEach(() => vi.resetAllMocks())
for (const [route, method, name, scope, permission, body] of routes) {
  const handler = (
    route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
  ).options.server.handlers[method]!
  const invoke = service[name]
  async function call(scopes: ApiKeyScope[], permissions: PermissionKey[], input: unknown = body) {
    const auth = personalContext(scopes, ...permissions)
    lookup.key.mockResolvedValueOnce(auth.apiKey)
    lookup.authority.mockResolvedValueOnce(auth)
    invoke.mockResolvedValue({ ok: true })
    const request = new Request('https://example.org/api/v1/example?language=fr', {
      method,
      headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(input) }),
    })
    return handler({ request })
  }
  describe(name, () => {
    it('passes with ' + scope + ' and ' + permission, async () => {
      expect((await call([scope], [permission])).status).toBe(200)
      expect(invoke).toHaveBeenCalledOnce()
      if (body) expect(invoke).toHaveBeenCalledWith(body)
    })
    it('requires the correct area and access level', async () => {
      expect((await call([scope], [])).status).toBe(403)
      const other = permission === P.HELP_CENTER_MANAGE ? P.SETTINGS_MANAGE : P.HELP_CENTER_MANAGE
      expect((await call([scope], [other])).status).toBe(403)
      expect(
        (
          await call(
            [permission === P.HELP_CENTER_MANAGE ? 'write:settings' : 'write:article'],
            [permission]
          )
        ).status
      ).toBe(403)
      if (method !== 'GET') {
        const read = permission === P.HELP_CENTER_MANAGE ? 'read:article' : 'read:settings'
        expect((await call([read], [permission])).status).toBe(403)
      }
      expect(invoke).not.toHaveBeenCalled()
    })
    if (name === 'translateHelp' || name === 'translateMessenger') {
      it('refuses mixed text areas, empty drafts and unsupported languages before translation', async () => {
        for (const invalid of [
          name === 'translateHelp' ? greeting : helpText,
          { ...body, texts: {} },
          { ...body, language: 'nonexistent' },
        ]) {
          expect((await call([scope], [permission], invalid)).status).toBe(400)
        }
        expect(invoke).not.toHaveBeenCalled()
      })
    }
    if (name === 'changeWidget')
      it('requires a reviewed revision and a valid patch', async () => {
        for (const invalid of [
          { revision },
          { enabled: true, defaultBoard: 'requests' },
          { revision: 'x'.repeat(64), defaultBoard: 'requests' },
          { revision, unknown: true, defaultBoard: 'requests' },
        ]) {
          expect((await call([scope], [permission], invalid)).status).toBe(400)
        }
        expect(invoke).not.toHaveBeenCalled()
      })
  })
}
