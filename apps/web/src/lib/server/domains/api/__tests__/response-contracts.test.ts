import { beforeAll, describe, expect, it } from 'vitest'
import type { generateOpenAPISpec } from '../openapi'

let components: ReturnType<typeof generateOpenAPISpec>['components']
let paths: ReturnType<typeof generateOpenAPISpec>['paths']
beforeAll(async () => {
  const { generateOpenAPISpec } = await import('../openapi')
  await import('../schemas')
  const document = generateOpenAPISpec()
  paths = document.paths
  components = document.components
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
  it('includes skipped steps in workflow previews', () => {
    expect(response('get', '/workflows/{workflowId}/preview/{conversationId}', 200)).toHaveProperty(
      'properties.data.properties.trace.items.properties.outcome.enum',
      ['planned', 'parked', 'end']
    )
    expect(response('get', '/workflows/{workflowId}/preview/{conversationId}', 200)).toHaveProperty(
      'properties.data.properties.trace.items.properties.skipReason.type',
      'string'
    )
  })

  it('documents self-revocation without accepting a target key', () => {
    const operation = paths?.['/me/key']?.delete
    expect(response('delete', '/me/key', 200)).toEqual(response('delete', '/keys/{keyId}', 200))
    expect(operation?.parameters ?? []).toEqual([])
    expect(operation?.requestBody).toBeUndefined()
  })

  it('shares optional error details across client refusals', () => {
    expect(components?.schemas?.ErrorDetails).toMatchObject({
      properties: {
        reason: { type: 'string', pattern: '^[A-Z0-9_]{1,64}$' },
        requiredScope: { type: 'string' },
        requiredPermission: { type: 'string' },
      },
    })
    const shared = {
      properties: {
        error: { properties: { details: { $ref: '#/components/schemas/ErrorDetails' } } },
      },
    }
    for (const status of [400, 403, 404]) {
      expect(response('delete', '/statuses/{statusId}', status)).toMatchObject(shared)
    }
    expect(response('delete', '/statuses/{statusId}', 401)).not.toHaveProperty(
      'properties.error.properties.details'
    )
    expect(response('patch', '/statuses/{statusId}', 409)).toMatchObject(shared)
  })

  it('reports whether the workspace accepts subscription changes in GET /me', () => {
    expect(response('get', '/me', 200)).toMatchObject({
      properties: {
        data: {
          properties: {
            deployment: {
              required: expect.arrayContaining(['subscriptionChanges']),
              properties: { subscriptionChanges: { type: 'boolean' } },
            },
          },
        },
      },
    })
  })

  it.each(['/billing/reviews', '/billing/changes'])('documents the opt-in for POST %s', (path) => {
    expect(paths?.[path]?.post?.description).toContain('409 BILLING_CHANGES_OFF')
  })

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
    ['post', '/posts', 400, 'FILE_EXPIRED'],
    ['patch', '/posts/{postId}', 400, 'FILE_EXPIRED'],
    ['patch', '/posts/{postId}', 400, 'INVALID_OWNER'],
    ['post', '/posts/{postId}/comments', 400, 'FILE_EXPIRED'],
    ['patch', '/comments/{commentId}', 400, 'FILE_EXPIRED'],
    ['post', '/tickets', 400, 'FILE_EXPIRED'],
    ['post', '/tickets/{ticketId}/reply', 400, 'FILE_EXPIRED'],
    ['post', '/tickets/{ticketId}/note', 400, 'FILE_EXPIRED'],
    ['post', '/conversations/{conversationId}/reply', 400, 'FILE_EXPIRED'],
    ['post', '/conversations/{conversationId}/note', 400, 'FILE_EXPIRED'],
    ['post', '/tickets/{ticketId}/assign', 400, 'INVALID_ASSIGNEE'],
    ['post', '/exports', 409, 'EXPORT_ACTIVE'],
    ['get', '/exports/{exportId}/download', 409, 'EXPORT_INVALID'],
    ['get', '/exports/{exportId}/download', 409, 'EXPORT_NOT_READY'],
    ['post', '/integration-sync/{operationId}/recover', 409, 'SYNC_CHANGED'],
    ['post', '/portal/invitations/{invitationId}/resend', 409, 'INVITE_HELD'],
    ['post', '/portal/invitations/{invitationId}/resend', 400, 'INVITE_EXPIRED'],
    ['post', '/portal/invitations/{invitationId}/resend', 409, 'INVITE_EXPIRED'],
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

  it('distinguishes a missing export from an expired download', () => {
    expect(response('get', '/exports/{exportId}/download', 404)).toMatchObject({
      properties: {
        error: {
          properties: {
            code: { enum: ['NOT_FOUND', 'EXPORT_EXPIRED'] },
          },
        },
      },
    })
  })

  it('requires a workspace match before starting an export', () => {
    expect(response('post', '/exports', 412)).toMatchObject({
      properties: { error: { properties: { code: { const: 'WRONG_WORKSPACE' } } } },
    })
  })

  for (const prefix of ['billing', 'workspace']) {
    it.each(['board', 'seats', 'components', 'domains'])(
      'describes ' + prefix + ' limit conflicts and invalid choices for %s',
      (resource) => {
        const path = '/' + prefix + '/limits/' + resource
        expect(response('put', path, 409)).toMatchObject({
          properties: {
            error: {
              properties: {
                code: {
                  enum: ['CONFLICT', 'STALE_LIMITS', 'LIMIT_INACTIVE'],
                },
              },
            },
          },
        })
        const codes = ['VALIDATION_ERROR', 'BAD_REQUEST', 'LIMIT_UNKNOWN', 'LIMIT_TOO_MANY']
        if (resource === 'board') codes.push('LIMIT_READ_ONLY')
        expect(response('put', path, 400)).toMatchObject({
          properties: { error: { properties: { code: { enum: codes } } } },
        })
      }
    )
  }

  it.each([
    ['/posts', 'maxPosts'],
    ['/portal/invitations/{invitationId}/resend', 'portalInvitesPerDay'],
  ] as const)('describes the plan limit response for POST %s', (path, limit) => {
    expect(response('post', path, 402)).toMatchObject({
      required: expect.arrayContaining(['error', 'message', 'limit', 'current', 'max']),
      properties: {
        error: { const: 'tier_limit_exceeded' },
        limit: { const: limit },
        current: { type: 'integer' },
        max: { type: 'integer' },
        message: { type: 'string' },
      },
    })
  })

  const dailyTeamInvites = {
    required: expect.arrayContaining(['error', 'limit', 'message', 'current', 'max', 'remaining']),
    properties: {
      limit: { const: 'teamInvitesPerDay' },
      error: { const: 'tier_limit_exceeded' },
      message: { type: 'string' },
      current: { type: 'integer' },
      max: { type: 'integer' },
      remaining: { type: 'integer' },
    },
  }
  const lockedCustomRole = {
    required: ['error', 'message', 'limit'],
    properties: {
      limit: { const: 'maxCustomRoles' },
      error: { const: 'tier_limit_exceeded' },
      message: { type: 'string' },
    },
  }
  const seatLimit = {
    required: expect.arrayContaining(['error', 'limit', 'message', 'needed', 'free']),
    properties: { limit: { const: 'maxTeamSeats' }, error: { const: 'tier_limit_exceeded' } },
  }

  it('includes counts when a workspace cannot create another role', () => {
    expect(response('post', '/roles', 402)).toMatchObject({
      required: expect.arrayContaining(['error', 'message', 'limit', 'current', 'max']),
      properties: {
        limit: { const: 'maxCustomRoles' },
        error: { const: 'tier_limit_exceeded' },
        current: { type: 'integer' },
        max: { type: 'integer' },
      },
    })
  })

  it.each([
    ['patch', '/roles/{roleId}'],
    ['delete', '/roles/{roleId}'],
    ['post', '/keys'],
    ['put', '/keys/{keyId}/role'],
  ] as const)('documents a locked custom role without counts on %s %s', (method, path) => {
    expect(response(method, path, 402)).toMatchObject(lockedCustomRole)
  })

  it.each(['/principals/{principalId}', '/members/{principalId}'])(
    'keeps the seat error and the locked role error on PATCH %s',
    (path) => {
      expect(response('patch', path, 402)).toMatchObject({ anyOf: [seatLimit, lockedCustomRole] })
    }
  )

  it('distinguishes the seat limit, daily invitation limit and locked custom roles', () => {
    expect(response('post', '/invitations', 402)).toMatchObject({
      anyOf: [seatLimit, dailyTeamInvites, lockedCustomRole],
    })
  })

  it('checks the daily limit and custom role on resend without reserving another seat', () => {
    expect(response('post', '/invitations/{invitationId}/resend', 402)).toMatchObject({
      anyOf: [dailyTeamInvites, lockedCustomRole],
    })
  })

  it('keeps assignment, file and plan errors on the operations that can return them', () => {
    expect(response('post', '/tickets', 400)).toMatchObject({
      properties: {
        error: {
          properties: { code: { enum: ['VALIDATION_ERROR', 'BAD_REQUEST', 'FILE_EXPIRED'] } },
        },
      },
    })
    expect(response('post', '/tickets/{ticketId}/priority', 400)).toMatchObject({
      properties: {
        error: { properties: { code: { enum: ['VALIDATION_ERROR', 'BAD_REQUEST'] } } },
      },
    })
    expect(paths?.['/posts/{postId}']?.patch?.responses?.['402']).toBeUndefined()
    expect(paths?.['/portal/invitations']?.post?.responses?.['402']).toBeUndefined()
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
