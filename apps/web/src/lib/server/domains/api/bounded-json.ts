import type { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'

// Older clients sent no body on restoration and clearing. A supplied body
// must be valid even when the operation still accepts the legacy form.
export async function readOptionalJson<T extends Record<string, unknown>>(
  request: Request,
  schema: z.ZodType<T>,
  limit: number
) {
  if (
    request.body === null &&
    !request.headers.has('content-type') &&
    !request.headers.has('transfer-encoding') &&
    (request.headers.get('content-length') ?? '0') === '0'
  ) {
    return schema.parse({})
  }
  const input = await readBoundedJson(request, schema, limit)
  if (Object.keys(input).length === 0)
    throw new ValidationError('VALIDATION_ERROR', 'Supply the selector or omit the body.')
  return input
}

// Allocate only up to the reviewed operation's limit, even for a chunked
// request with no trustworthy Content-Length. Never include source values
// or a Zod failure containing customer text in the response.
export async function readBoundedJson<T>(request: Request, schema: z.ZodType<T>, limit: number) {
  const fail = () =>
    new ValidationError('VALIDATION_ERROR', 'Invalid JSON request for this operation.')
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('content-type') ?? ''))
    throw fail()
  const reader = request.body?.getReader()
  if (!reader) throw fail()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit)
        throw new ValidationError('BODY_TOO_LARGE', 'Split the request into smaller selections.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  try {
    const data: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    )
    return schema.parse(data)
  } catch {
    throw fail()
  }
}
