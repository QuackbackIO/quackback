import { expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { uuid } from '../../product/api-rest-feedback'
import type { Wire } from '../../support/api-client'
import { collections, test } from '../../product/rest-journeys'

collections([
  {
    title: 'API-R-200 a company currency field preserves its units',
    path: 'company-attributes',
    scope: 'write:feedback',
    permission: 'company.manage',
    fields: (label) => ({
      key: label.replaceAll('-', '_'),
      label,
      type: 'currency',
      currencyCode: 'GBP',
    }),
  },
  {
    title: 'API-R-201 a person field keeps its label and type',
    path: 'user-attributes',
    scope: 'write:feedback',
    permission: 'user_attribute.manage',
    fields: (label) => ({
      key: label.replaceAll('-', '_'),
      label,
      type: 'boolean',
      description: 'Requested a callback',
    }),
  },
  {
    title: 'API-R-202 a manual segment is addressable by its slug',
    path: 'segments',
    scope: 'write:feedback',
    permission: 'segment.manage',
    detail: true,
    fields: (name) => ({ name, slug: name, type: 'manual', description: 'Requested early access' }),
  },
  {
    title: 'API-R-203 a release label keeps its color',
    path: 'changelog/labels',
    scope: 'write:changelog',
    permission: 'changelog.manage',
    fields: (name) => ({ name, color: '#315ead' }),
  },
  {
    title: 'API-R-204 a disabled guidance rule keeps its instructions',
    path: 'ai/guidance',
    scope: 'write:feedback',
    listField: 'rules',
    fields: (name) => ({
      name,
      instruction: 'Ask for the order number.',
      appliesWhen: 'Order changes',
      enabled: false,
    }),
  },
  {
    title: 'API-R-205 an incident template preserves its impact and public update',
    path: 'status/templates',
    scope: 'write:feedback',
    permission: 'status_page.manage',
    fields: (name) => ({
      name,
      title: 'Search is slow',
      body: 'We are checking the index.',
      impact: 'minor',
    }),
  },
  {
    title: 'API-R-206 a monitor group keeps its sharing policy',
    path: 'status/groups',
    scope: 'write:feedback',
    permission: 'status_page.manage',
    fields: (name) => ({ name, collapsed: true, shareIncident: false }),
  },
])

test(
  'API-R-207 a new tag appears once on the person and in the directory',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker }) => {
    const { principalId } = await writer.create('users/identify', {
      email: `${marker}@people.example`,
    })
    const path = `users/${principalId}/tags`
    const tags = async () =>
      (await reader.get('user-tags')).filter((tag: Wire) => tag.name === marker)
    await reader.refused('POST', path, { name: marker }, 'write:feedback', 'people.manage')
    expect(await tags()).toEqual([])
    expect(await reader.get(path)).toEqual([])
    const { tagId } = await writer.request('POST', path, { name: marker })
    try {
      expect(await writer.request('POST', path, { userTagId: tagId })).toEqual({
        principalId,
        tagId,
      })
      expect(await tags()).toMatchObject([{ id: tagId, name: marker }])
      expect(await reader.get(path)).toEqual(await tags())
      expect(await writer.remove(`${path}/${tagId}`)).toEqual({ principalId, tagId })
      expect(await reader.get(path)).toEqual([])
    } finally {
      await writer.request('DELETE', `users/${principalId}`, undefined, 204)
      await supportDb()`DELETE FROM user_tags WHERE id = ${uuid(tagId)} AND name = ${marker}`
    }
  }
)
