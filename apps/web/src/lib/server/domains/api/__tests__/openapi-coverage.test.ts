/**
 * Guard: every public REST route under routes/api/v1 must be documented in the
 * OpenAPI spec. The route list is derived from the route files themselves (the
 * createFileRoute path plus the exported method handlers), so a new route
 * without a matching registerPath call fails here.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const ROUTES_DIR = join(__dirname, '../../../../../routes/api/v1')
const NOT_DOCUMENTED = new Set(['openapi.json.ts', 'docs.ts'])
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

function routeFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name.startsWith('-')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...routeFiles(full))
    else if (name.endsWith('.ts') && !NOT_DOCUMENTED.has(relative(ROUTES_DIR, full))) {
      out.push(full)
    }
  }
  return out
}

/** `METHOD /path` in OpenAPI form, relative to the `/api/v1` server URL. */
function routeOperations(file: string): string[] {
  const src = readFileSync(file, 'utf8')
  const match = src.match(/createFileRoute\(\s*'\/api\/v1([^']*)'/)
  if (!match) throw new Error(`No createFileRoute path in ${file}`)
  const path = (match[1].replace(/\/$/, '') || '/').replace(/\$(\w+)/g, '{$1}')
  return methodsOf(file, src).map((m) => `${m} ${path}`)
}

/**
 * Methods a route file serves. Handlers are normally an inline object; alias
 * routes pass an imported handlers object, so follow that import.
 */
function methodsOf(file: string, src: string): string[] {
  const has = (code: string, m: string) => new RegExp(`^\\s+${m}\\s*:`, 'm').test(code)
  const inline = METHODS.filter((m) => has(src, m))
  if (inline.length > 0) return [...inline]
  const ref = src.match(/handlers:\s*(\w+)\s*[,}]/)?.[1]
  const from =
    ref && src.match(new RegExp(`import\\s*{[^}]*\\b${ref}\\b[^}]*}\\s*from\\s*'(\\.[^']+)'`))
  if (!from) return []
  const target = join(dirname(file), `${from[1]}.ts`)
  return methodsOf(target, readFileSync(target, 'utf8'))
}

describe('OpenAPI coverage', () => {
  it('documents every route under routes/api/v1', async () => {
    const { generateOpenAPISpec } = await import('../openapi')
    await import('../schemas')
    const spec = generateOpenAPISpec() as { paths?: Record<string, Record<string, unknown>> }

    const documented = new Set<string>()
    for (const [path, item] of Object.entries(spec.paths ?? {})) {
      for (const m of METHODS) if (item[m.toLowerCase()]) documented.add(`${m} ${path}`)
    }

    const routes = routeFiles(ROUTES_DIR).flatMap(routeOperations)
    expect(routes.length).toBeGreaterThan(100)

    const missing = routes.filter((op) => !documented.has(op)).sort()
    expect(missing, `Routes without a registerPath call:\n${missing.join('\n')}`).toEqual([])

    // The reverse: nothing documented that no route serves.
    const served = new Set(routes)
    const phantom = [...documented].filter((op) => !served.has(op)).sort()
    expect(phantom, `Documented operations with no route:\n${phantom.join('\n')}`).toEqual([])
  })

  it('documents the optional warning on a successful workflow resume', async () => {
    const { generateOpenAPISpec } = await import('../openapi')
    await import('../schemas')
    const status = generateOpenAPISpec().paths?.['/workflows/{workflowId}/status']
    const response = status?.put?.responses?.['200']
    const data = ['content', 'application/json', 'schema', 'properties', 'data']
    expect(response).toHaveProperty([...data, 'properties', 'resumeWarning'])
    expect(response).toHaveProperty(
      [...data, 'required'],
      expect.not.arrayContaining(['resumeWarning'])
    )
  })

  it('documents unavailable types in ticket creation and type lookups without changing unrelated 404s', async () => {
    const { generateOpenAPISpec } = await import('../openapi')
    await import('../schemas')
    const spec = generateOpenAPISpec()
    const expectCode = (
      path: string,
      method: 'post' | 'get' | 'patch' | 'delete',
      code: object
    ) => {
      expect(spec.paths?.[path]?.[method]?.responses?.['404'], method + ' ' + path).toMatchObject({
        content: {
          'application/json': { schema: { properties: { error: { properties: { code } } } } },
        },
      })
    }
    const missingType = { const: 'TICKET_TYPE_NOT_FOUND' }
    for (const method of ['get', 'patch', 'delete'] as const)
      expectCode('/ticket-types/{ticketTypeId}', method, missingType)
    expectCode('/ticket-types/{ticketTypeId}/restore', 'post', missingType)
    expectCode('/tickets', 'post', { enum: ['NOT_FOUND', 'TICKET_TYPE_NOT_FOUND'] })
    expectCode('/tickets/{ticketId}', 'get', { const: 'NOT_FOUND' })
  })

  it('documents the board limit on create without adding it to reads', async () => {
    const { generateOpenAPISpec } = await import('../openapi')
    await import('../schemas')
    const boards = generateOpenAPISpec().paths?.['/boards']
    expect(boards?.post?.responses?.['402']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            properties: {
              error: { const: 'tier_limit_exceeded' },
              limit: { const: 'maxBoards' },
              message: { type: 'string' },
              current: { type: 'integer' },
              max: { type: 'integer' },
            },
            required: expect.arrayContaining(['error', 'message', 'limit', 'current', 'max']),
          },
        },
      },
    })
    expect(boards?.get?.responses).not.toHaveProperty('402')
  })

  it('documents size and storage errors on asset uploads only', async () => {
    const { requestBodyLimit } = await import('@/lib/server/request-body-limit')
    const { generateOpenAPISpec } = await import('../openapi')
    await import('../schemas')
    const paths = generateOpenAPISpec().paths
    for (const path of [
      '/assets/icon',
      '/assets/favicon',
      '/assets/header-logo',
      '/assets/font',
      '/assets/agent-avatar',
      '/assets/article-image',
      '/assets/changelog-image',
      '/assets/post-image',
      '/profile/avatar',
      '/widget/hero',
    ]) {
      const responses = paths?.[path]?.post?.responses
      const maxMiB = requestBodyLimit('/api/v1' + path) / (1024 * 1024)
      expect(responses?.['413'], path).toMatchObject({
        description: expect.stringContaining(`${maxMiB} MiB`),
        content: {
          'application/json': {
            schema: {
              anyOf: [
                { properties: { code: { const: 'REQUEST_TOO_LARGE' }, error: { type: 'string' } } },
                { properties: { error: { properties: { code: { const: 'PAYLOAD_TOO_LARGE' } } } } },
              ],
            },
          },
        },
      })
      expect(responses?.['503'], path).toMatchObject({
        content: {
          'application/json': {
            schema: {
              properties: {
                error: {
                  properties: {
                    code: { enum: ['STORAGE_NOT_CONFIGURED', 'SERVICE_UNAVAILABLE'] },
                    message: { type: 'string' },
                    requestId: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      })
    }
    for (const response of [paths?.['/assets/status']?.get, paths?.['/profile/avatar']?.delete]) {
      expect(response?.responses).not.toHaveProperty('413')
      expect(response?.responses).not.toHaveProperty('503')
    }
  })
})
