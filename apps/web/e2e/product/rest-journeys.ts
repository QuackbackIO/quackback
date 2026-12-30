import { test as base, expect } from '../support/fixtures'
import { expectJson, type Wire } from '../support/api-client'
import { expectForbidden, keyApi, type KeyApi } from './api-rest-keys'

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
type Input = Record<string, unknown>

export function checkSecrets(text: string) {
  expect(/qb_[a-f0-9]{48}/i.test(text), 'Response includes a bearer key').toBe(false)
  expect(
    /"(?:secret|keyHash|signingSecret|clientSecret|accessToken|refreshToken|passwordHash|apiKey|token|s3Key|signedUrl)"\s*:\s*"[^"]+"/i.test(
      text
    ),
    'Response includes a credential or storage reference'
  ).toBe(false)
}

export function client(key: KeyApi) {
  async function send(
    method: Method,
    path: string,
    data?: Input | Buffer,
    headers?: Record<string, string>
  ) {
    const response = await key.api.fetch(`/api/v1/${path}`, {
      method,
      data,
      headers,
      maxRedirects: 0,
    })
    checkSecrets(JSON.stringify(response.headers()))
    if (response.headers()['content-type'] !== 'application/zip')
      checkSecrets(await response.text())
    return response
  }
  async function request(method: Method, path: string, data?: Input | Buffer, status = 200) {
    if (status === 204) {
      const response = await send(method, path, data)
      expect(response.status()).toBe(204)
      expect(await response.text()).toBe('')
      return
    }
    return (await expectJson(await send(method, path, data), status)).data
  }
  return {
    send,
    async patchArea(area: string, data: Input, revision: string) {
      const res = await send('PATCH', `settings/${area}`, data, { 'if-match': `"${revision}"` })
      return (await expectJson(res, 200)).data
    },
    request,
    get: (path: string) => request('GET', path),
    create: (path: string, data: Input) => request('POST', path, data, 201),
    remove: (path: string) => request('DELETE', path, {}),
    async refused(
      method: Method,
      path: string,
      data: Input | Buffer | undefined,
      scope: string,
      permission?: string,
      message?: string
    ) {
      const res = await send(method, path, data)
      await expectForbidden(
        res,
        message ??
          `This API key is missing the '${scope}' scope` +
            (permission ? ` required by '${permission}'` : ''),
        { requiredScope: scope, ...(permission ? { requiredPermission: permission } : {}) }
      )
    },
  }
}

type Rest = ReturnType<typeof client>
type Clients = { writer: Rest; reader: Rest }

export const test = base.extend<{
  rest: Clients
  ownAccount: boolean
  billing: boolean
}>({
  ownAccount: false,
  billing: false,
  rest: async ({ playwright, baseURL, people, newTeammate, ownAccount, billing }, use) => {
    const creatorEmail = ownAccount
      ? (await newTeammate({ roleKey: 'owner', principalRole: 'admin' })).email
      : people.people.admin.email
    const keys: KeyApi[] = []
    async function personal(scopes: string[]) {
      const key = await keyApi(playwright, baseURL, { creatorEmail, kind: 'personal', scopes })
      keys.push(key)
      return client(key)
    }
    try {
      const writer = await personal([
        'write:feedback',
        'write:article',
        'write:changelog',
        'write:settings',
        'write:chat',
        'write:access',
        'write:account',
        'write:exports',
        ...(billing ? ['write:billing'] : []),
      ])
      const reader = await personal([
        'read:feedback',
        'read:article',
        'read:chat',
        'read:settings',
        'read:access',
        'read:account',
        'read:exports',
        ...(billing ? ['read:billing'] : []),
      ])
      await use({ writer, reader })
    } finally {
      for (const key of keys) {
        try {
          expect(await client(key).remove('me/key')).toEqual({ id: key.id, revoked: true })
        } finally {
          await key.api.dispose()
        }
      }
    }
  },
})

interface Collection {
  title: string
  path: string
  scope: string
  permission?: string
  fields: (marker: string) => Input
  expected?: Input
  detail?: boolean
  archive?: boolean
  listField?: string
}

export function collections(cases: Collection[]) {
  for (const {
    title,
    path,
    scope,
    permission,
    fields,
    expected,
    detail,
    archive,
    listField,
  } of cases) {
    test(title, { tag: '@core' }, async ({ rest: { writer, reader }, marker }) => {
      const data = fields(marker)
      const rows = async () => {
        const body = await reader.get(path)
        const list = listField ? body[listField] : body
        return list.filter((row: Wire) =>
          data.key ? row.key === data.key : row.name === data.name
        )
      }
      await reader.refused('POST', path, data, scope, permission)
      expect(await rows()).toEqual([])
      const { id, slug } = await writer.create(path, data)
      expect(id).toBeTruthy()
      const item = `${path}/${path === 'segments' ? slug : id}`
      try {
        const saved = { id, ...data, ...expected }
        expect(await rows()).toMatchObject([saved])
        if (detail) expect(await reader.get(item)).toMatchObject(saved)
      } finally {
        if (archive) await writer.request('POST', `${item}/archive`)
        else await writer.remove(item)
      }
      expect(await rows()).toEqual([])
    })
  }
}
