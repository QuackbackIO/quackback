import { createHash } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { createId } from '@quackback/ids'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { buildWorkspaceExport } from '../workspace-export'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { upload } = vi.hoisted(() => ({
  upload: vi.fn(async (_key: string, data: Uint8Array, _type: string) => Buffer.from(data)),
}))
vi.mock('@/lib/server/storage/s3', () => ({ uploadObject: upload, deleteObject: vi.fn() }))

const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('workspace export receipt', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('describes the exact ZIP sent to storage, including the manifest', async () => {
    const id = createId('export_run')
    const result = await buildWorkspaceExport(id, 'synthetic')
    expect(upload).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith(
      'exports/' + id + '.zip',
      expect.any(Uint8Array),
      'application/zip'
    )
    const bytes = await upload.mock.results[0]!.value
    expect(result.sizeBytes).toBe(bytes.length)
    expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    const manifest = JSON.parse(strFromU8(unzipSync(bytes)['manifest.json']!))
    expect(manifest).toMatchObject({
      format_version: 1,
      workspace_slug: 'synthetic',
      entities: result.entityCounts,
    })
  })
})
