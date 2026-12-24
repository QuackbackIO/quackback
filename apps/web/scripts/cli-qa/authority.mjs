/**
 * A behavioral counterpart to the source-based authorization matrix.
 * Only the disposable loopback workspace runner calls these functions.
 * Every generated case is labelled by the route template, never a credential,
 * customer identifier, real address or payload.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from '../../../../packages/cli/tests/operation-inputs.mjs'

function catalog(name) {
  return JSON.parse(
    readFileSync(
      new URL('../../../../packages/cli/src/api/' + name + '.json', import.meta.url),
      'utf8'
    )
  )
}
const wire = catalog('catalog.generated')
const manifest = catalog('manifest')
assert.deepEqual(Object.keys(wire).sort(), Object.keys(manifest).sort())
const routes = Object.entries(manifest).map(([key, policy]) => {
  const [method, template] = key.split(' ')
  return { ...wire[key], ...policy, key, method, template }
})

function denied(route, key, status, label) {
  return {
    title: label + ' · ' + route.key,
    async run({ api, cli, categoryId, articleId, privateId, internalGuide }) {
      const { path, query, body } = request(route)
      if (
        key === 'demoted' &&
        route.permission === 'help_center.manage for drafts and restricted content'
      ) {
        // The list remains useful to public readers. It must include *only*
        // the public guide, despite the full scopes held at issue.
        if (route.template === '/help-center/categories') {
          const list = (await api('help-center/categories', { key })).data
          assert.deepEqual(
            list.map((row) => row.id),
            [categoryId]
          )
          assert.equal(list[0].articleCount, 1)
          return
        }
        if (route.template === '/help-center/articles') {
          const list = (await api('help-center/articles?status=all', { key })).data
          assert.deepEqual(
            list.map((row) => row.id),
            [articleId]
          )
          return
        }
        const target = route.template
          .slice(1)
          .replace('{articleId}', internalGuide)
          .replace('{categoryId}', privateId)
        const refusal = await api(target, {
          key,
          status: 403,
          method: route.method,
          ...(route.method === 'GET' ? {} : { body }),
        })
        assert.equal(refusal.error.code, 'FORBIDDEN')
        return
      }
      if (key === 'demoted' && route.template === '/settings/receipts/{receiptId}/undo') {
        // The server finds the protected area on the receipt itself.
        await cli(['settings', 'plan', 'portal', '--out', 'portal.json', '--data', '-'], {
          input: '{"displayName":"Synthetic"}',
        })
        const { receipt } = (await cli(['settings', 'apply', 'portal.json', '--yes'])).data
        await api('settings/receipts/' + receipt.id + '/undo', {
          method: 'POST',
          key,
          status: 403,
          body: {},
        })
        assert.equal((await cli(['settings', 'get', 'portal'])).data.value.displayName, 'Synthetic')
        return
      }
      const search = new URLSearchParams(query)
      if (route.key === 'PATCH /settings/{area}') search.set('dry_run', 'true')
      const emptyList = key === 'demoted' && route.key === 'GET /settings'
      const response = await api(path.slice(1) + (search.size ? '?' + search : ''), {
        key,
        status: emptyList ? 200 : status,
        method: route.method,
        ...(route.method === 'GET'
          ? {}
          : { body: route.key === 'PATCH /settings/{area}' ? { displayName: 'Synthetic' } : body }),
      })
      if (emptyList) assert.deepEqual(response.data, [])
      else {
        assert.ok(response.error?.code, 'Expected a structured API error')
        assert.ok(response.data == null, 'A denied operation returned data')
      }
    },
  }
}

// Keep every isolated database below the normal rate limit. The identity
// preflight uses a separate key in each case, including the no-key tests.
function groups(prefix, cases, limit = 83) {
  const suites = {}
  for (let i = 0; i < cases.length; i += limit) {
    const group = cases.slice(i, i + limit)
    const suffix = String.fromCharCode(97 + i / limit)
    assert.match(suffix, /^[a-z]$/)
    suites['gate' + prefix + suffix] = async (ctx) => {
      for (const task of group) await ctx.check(task.title, () => task.run(ctx))
    }
  }
  return suites
}

export function authority() {
  const scopes = routes.flatMap((route) => {
    if (!route.scope) return []
    return route.scope
      .split(' + ')
      .filter((s) => /^(read|write):/.test(s))
      .filter((s) => !s.startsWith('read:') || !route.scope.includes(s.replace('read:', 'write:')))
      .map((s) => denied(route, s.replaceAll(' ', ''), 403, 'Missing ' + s))
  })
  return {
    ...groups(
      'anonymous',
      routes.map((r) => denied(r, null, 401, 'No credential'))
    ),
    ...groups(
      'revoked',
      routes.map((r) => denied(r, 'revoked', 401, 'Revoked key'))
    ),
    ...groups('scope', scopes),
    ...groups(
      'role',
      routes
        .filter((r) => r.permission)
        .map((r) => denied(r, 'demoted', 403, 'Role grants removed'))
    ),
    ...groups('read', routes.filter((r) => r.method === 'GET').map(readCase), 30),
  }
}

// When a resource is deliberately absent, pin its public failure. Separate
// end-to-end scenarios exercise real reviewed imports, downloads and Cloud.
function readCase(route) {
  return {
    title: 'Read · ' + route.key,
    async run(ctx) {
      const { cli, api, catalogIds: ids } = ctx
      const key = 'every'
      const sample = request(route)
      if (route.template.includes('{webhookId}') && !ids.webhookId) {
        ids.webhookId = (
          await cli(['webhooks', 'create', '--data', '-', '--yes'], {
            key,
            input: JSON.stringify({
              url: 'https://events.example.test/hooks',
              events: ['post.created'],
            }),
          })
        ).data.id
      }
      let index = 0
      const path = route.template.replace(/\{(\w+)\}/g, (_, name) => {
        const example = sample.args[index++]
        if (name === 'principalId' && route.template.startsWith('/users/')) return ids.customerId
        return name === 'locale' ? 'fr' : (ids[name] ?? ctx[name] ?? example)
      })
      const query = sample.query
      if (query.canonicalPostId) query.canonicalPostId = ids.anotherPostId
      if (query.conversationId) query.conversationId = ids.conversationId
      if (route.template === '/domains/detail') query.name = 'portal.example.com'
      if (query.kind) query.kind = 'repo'
      if (query.record) query.record = '1'
      if (route.dedicated) {
        const search = new URLSearchParams(query)
        const reply = await api(path.slice(1) + (search.size ? '?' + search : ''), {
          key,
          status: route.template.includes('exports') ? 409 : 404,
        })
        assert.ok(reply.error?.code)
        return
      }
      const args = ['api', 'get', path]
      if (Object.keys(query).length) args.push('--query', JSON.stringify(query))
      const expected = route.template.startsWith('/billing/reviews/')
        ? 'BILLING_NOT_FOUND'
        : route.template.startsWith('/billing') && route.template !== '/billing/limits'
          ? 'BILLING_DISABLED'
          : route.template.startsWith('/imports/') && route.template !== '/imports/runs'
            ? 'IMPORT_NOT_FOUND'
            : null
      const issue = route.template.includes('/issue-operations/')
      const result = await cli(args, { key, code: expected ? 1 : issue ? 11 : 0 })
      if (issue) {
        assert.equal(result.error.code, 'issue_incomplete')
        assert.equal(result.data.state, 'failed')
      }
      if (expected) {
        assert.equal(result.error.serverCode, expected)
        return
      }
      assert.ok(result.data !== null && typeof result.data === 'object')
      assert.equal(Array.isArray(result.data), route.result === 'array')
      if (route.template === '/integrations/issue-search') {
        assert.deepEqual(result.data, [
          { title: 'Example issue', externalId: '23', displayId: 'org/repo#23' },
        ])
        const linked = await cli(
          [
            'tickets',
            'link-issue',
            ids.ticketId,
            '--provider',
            'github',
            '--reference',
            result.data[0].displayId,
            '--yes',
          ],
          { key }
        )
        assert.equal(linked.data.externalId, '23')
      }
      if (route.template.endsWith('/destinations'))
        assert.deepEqual(result.data, [{ id: 'org/repo', name: 'org/repo' }])
      if (route.template === '/integrations/issue-statuses')
        assert.deepEqual(
          result.data.map((row) => row.id),
          ['Open', 'Closed']
        )
      assert.doesNotMatch(
        JSON.stringify(result.data),
        /private-endpoint|provider-private-field|hidden-token|synthetic-only/
      )
    },
  }
}
