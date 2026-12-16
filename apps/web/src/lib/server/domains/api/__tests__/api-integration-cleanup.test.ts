// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { cleanupCreatedResources } from './api-integration.helpers'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('reports a refused cleanup and still removes the other live test fixtures', async () => {
  const remove = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', remove)

  await expect(
    cleanupCreatedResources({
      posts: ['post_one', 'post_two'],
      tags: [],
      roadmaps: [],
      boards: ['board_one'],
    })
  ).rejects.toThrow(/posts.*429/)

  expect(remove.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop())).toEqual([
    'post_one',
    'post_two',
    'board_one',
  ])
  expect(remove.mock.calls.every(([, init]) => init.method === 'DELETE')).toBe(true)
})

it('also finishes the cleanup after a network failure and reports both errors', async () => {
  const remove = vi
    .fn()
    .mockRejectedValueOnce(new Error('connection closed'))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', remove)

  await expect(
    cleanupCreatedResources({
      posts: ['post_one'],
      tags: ['tag_two'],
      roadmaps: [],
      boards: ['board_one'],
    })
  ).rejects.toThrow(/post_one.*request failed.*tag_two.*500/)
  expect(remove).toHaveBeenCalledTimes(3)
})

it('deletes child fixtures first even if the caller lists the board first', async () => {
  const remove = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', remove)

  await cleanupCreatedResources({
    boards: ['board_one'],
    roadmaps: ['roadmap_one'],
    tags: ['tag_one'],
    posts: ['post_one'],
  })

  expect(remove.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop())).toEqual([
    'post_one',
    'tag_one',
    'roadmap_one',
    'board_one',
  ])
})
