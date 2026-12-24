import { describe, expect, it } from 'vitest'
import { DocumentIngestError } from '@/lib/server/domains/assistant/document.service'
import { documentRefusalResponse } from '../-knowledge'

describe('documentRefusalResponse', () => {
  it('answers a refusal coded as the wrong type with 415, whatever its words', async () => {
    const res = await documentRefusalResponse(
      new DocumentIngestError('That file cannot be read here.', 400, 'unsupported_type')
    )
    expect(res?.status).toBe(415)
    expect((await res!.json()).error).toMatchObject({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'That file cannot be read here.',
    })
  })

  it("keeps any other refusal's own status", async () => {
    const tooLarge = await documentRefusalResponse(
      new DocumentIngestError('The file is too large. The limit is 50 MB.', 413, 'too_large')
    )
    expect(tooLarge?.status).toBe(413)
    expect((await tooLarge!.json()).error.code).toBe('PAYLOAD_TOO_LARGE')
    const untitled = await documentRefusalResponse(new DocumentIngestError('Add a title.'))
    expect(untitled?.status).toBe(400)
  })

  it('leaves any other error to the shared error path', async () => {
    expect(await documentRefusalResponse(new Error('boom'))).toBeNull()
  })
})
