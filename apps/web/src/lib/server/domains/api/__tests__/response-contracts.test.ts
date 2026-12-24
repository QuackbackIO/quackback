import { beforeAll, describe, expect, it } from 'vitest'
import type { generateOpenAPISpec } from '../openapi'

let paths: ReturnType<typeof generateOpenAPISpec>['paths']
beforeAll(async () => {
  const { generateOpenAPISpec } = await import('../openapi')
  await import('../schemas')
  paths = generateOpenAPISpec().paths
})

function response(
  method: 'get' | 'put' | 'patch' | 'post' | 'delete',
  path: string,
  status: number
) {
  const entry = paths?.[path]?.[method]?.responses?.[String(status)]
  if (!entry || !('content' in entry))
    throw new Error('Missing response on ' + method + ' ' + path + ' ' + status)
  return entry.content?.['application/json']?.schema
}

describe('OpenAPI response contracts', () => {
  it.each([
    '/principals/{principalId}',
    '/members/{principalId}',
    '/users/{principalId}',
    '/users/{principalId}/tags',
    '/users/{principalId}/card',
  ])('limits GET %s to principal IDs', (path) => {
    expect(paths?.[path]?.get?.parameters, path).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'principalId',
          in: 'path',
          required: true,
          schema: expect.objectContaining({
            minLength: 36,
            maxLength: 36,
            pattern: expect.stringMatching(/^\^principal_/),
          }),
        }),
      ])
    )
  })

  it.each([
    ['post', '/posts/{postId}/merge', 400, 'INVALID_MERGE'],
    ['put', '/settings/email/spam-filter', 409, 'STALE_REVIEW'],
    ['get', '/posts/{postId}/merge-preview', 400, 'INVALID_MERGE'],
    ['get', '/posts/{postId}/merge-preview', 400, 'INVALID_MERGE_TARGET'],
    ['get', '/imports/runs', 400, 'INVALID_CURSOR'],
    ['get', '/audit', 400, 'INVALID_CURSOR'],
    ['get', '/notifications', 400, 'INVALID_CURSOR'],
    ['get', '/status/monitors/{monitorId}/downtimes', 400, 'INVALID_CURSOR'],
    ['get', '/status/subscribers', 400, 'INVALID_CURSOR'],
    ['get', '/status/subscribers/follows', 400, 'INVALID_CURSOR'],
    ['get', '/status/subscribers/pending', 400, 'INVALID_CURSOR'],
    ['post', '/tickets/bulk', 400, 'INVALID_ASSIGNEE'],
    ['post', '/conversations/bulk', 400, 'INVALID_ASSIGNEE'],
    ['get', '/users', 400, 'INVALID_CURSOR'],
    ['get', '/tickets/{ticketId}/transcript', 400, 'TRANSCRIPT_TOO_LARGE'],
    ['get', '/tickets/{ticketId}/transcript', 400, 'INVALID_CURSOR'],
    ['get', '/conversations/{conversationId}/transcript', 400, 'INVALID_CURSOR'],
    ['post', '/tickets/{ticketId}/issue-operations', 409, 'STALE_REVIEW'],
    ['get', '/conversations/{conversationId}/transcript', 400, 'TRANSCRIPT_TOO_LARGE'],
    ['post', '/posts/{postId}/merge', 409, 'ALREADY_MERGED'],
    ['post', '/suggestions/{suggestionId}/accept', 400, 'INVALID_MERGE'],
    ['post', '/suggestions/{suggestionId}/accept', 400, 'INVALID_MERGE_TARGET'],
    ['post', '/suggestions/{suggestionId}/accept', 409, 'ALREADY_MERGED'],
    ['post', '/suggestions/{suggestionId}/accept', 409, 'INVALID_MERGE_TARGET'],
    ['get', '/inbox', 400, 'INVALID_CURSOR'],
    ['get', '/integration-sync', 400, 'INVALID_CURSOR'],
    ['get', '/segments/{slug}/members', 400, 'INVALID_CURSOR'],
    ['post', '/tickets/{ticketId}/mute', 400, 'NOT_WATCHING'],
    ['post', '/tickets/{ticketId}/unmute', 400, 'NOT_WATCHING'],
    ['post', '/tickets/{ticketId}/watchers', 400, 'INVALID_WATCHER'],
    ['put', '/posts/{postId}/voter-subscription', 400, 'NOT_A_VOTER'],
    ['patch', '/portal/access', 409, 'STALE_REVIEW'],
    ['patch', '/portal/appearance', 409, 'STALE_REVIEW'],
    ['patch', '/widget/configuration', 409, 'STALE_REVIEW'],
    ['post', '/assets/header-logo', 400, 'SVG_NOT_SAFE'],
    ['post', '/assets/font', 400, 'ASSET_FILE_TYPE'],
  ] as const)('documents %s %s %i %s', (verb, path, status, code) => {
    expect(response(verb, path, status)).toMatchObject({
      properties: {
        error: {
          properties: {
            code: {
              enum: expect.arrayContaining([code, status === 409 ? 'CONFLICT' : 'BAD_REQUEST']),
            },
          },
        },
      },
    })
  })

  it('describes malformed IDs on all directory detail routes', () => {
    for (const path of [
      '/principals/{principalId}',
      '/members/{principalId}',
      '/users/{principalId}',
    ]) {
      for (const method of ['get', 'delete'] as const) {
        expect(response(method, path, 400)).toMatchObject({
          properties: {
            error: {
              properties: {
                code: { enum: expect.arrayContaining(['BAD_REQUEST', 'VALIDATION_ERROR']) },
              },
            },
          },
        })
      }
    }
  })

  it('keeps unrelated errors specific', () => {
    expect(response('get', '/assets/status', 400)).toMatchObject({
      properties: {
        error: { properties: { code: { enum: ['VALIDATION_ERROR', 'BAD_REQUEST'] } } },
      },
    })
    expect(response('get', '/inbox', 409)).toMatchObject({
      properties: { error: { properties: { code: { const: 'CONFLICT' } } } },
    })
    expect(response('post', '/assets/font', 400)).not.toMatchObject({
      properties: {
        error: { properties: { code: { enum: expect.arrayContaining(['SVG_NOT_SAFE']) } } },
      },
    })
  })

  it('distinguishes stale workflows from ordinary reads', () => {
    const base = '/workflows/{workflowId}'
    for (const [method, suffix] of [
      ['patch', ''],
      ['put', '/status'],
      ['post', '/versions/{versionId}/restore'],
    ] as const) {
      const stale = paths?.[base + suffix]?.[method]?.responses?.['412']
      expect(stale).toMatchObject({
        description: expect.stringContaining('revision in the request body'),
      })
      expect(response(method, base + suffix, 412)).toMatchObject({
        properties: { error: { properties: { code: { const: 'REVISION_MISMATCH' } } } },
      })
      expect(JSON.stringify(stale)).not.toContain('If-Match')
    }
    expect(paths?.[base]?.get?.responses).not.toHaveProperty('412')
  })

  it('covers both the request limit and the import handler, plus missing or stale reviews', () => {
    const body = response('post', '/imports/plans', 413)
    expect(body).toMatchObject({
      anyOf: expect.arrayContaining([
        expect.objectContaining({
          properties: expect.objectContaining({
            code: expect.objectContaining({ const: 'REQUEST_TOO_LARGE' }),
          }),
        }),
        expect.objectContaining({
          properties: expect.objectContaining({
            error: expect.objectContaining({ type: 'object' }),
          }),
        }),
      ]),
    })
    const path = '/imports/plans/{planId}/diff'
    for (const status of [404, 412])
      expect(response('get', path, status)).toMatchObject({
        properties: { error: { properties: { code: { type: 'string' } } } },
      })
  })

  it('describes the dashboard counts, created tags and segment membership', () => {
    expect(response('get', '/analytics/dashboard', 200)).toMatchObject({
      properties: {
        data: {
          properties: {
            firstResponse: { required: expect.arrayContaining(['responded']) },
            timeToClose: { required: expect.arrayContaining(['closed']) },
          },
        },
      },
    })
    expect(response('post', '/conversation-tags', 201)).toMatchObject({
      properties: {
        data: { required: expect.arrayContaining(['description', 'createdAt', 'deletedAt']) },
      },
    })
    expect(response('get', '/users/{principalId}/segments', 200)).toMatchObject({
      properties: { data: { items: { required: expect.arrayContaining(['type']) } } },
    })
  })
})
