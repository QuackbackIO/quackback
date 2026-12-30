import {
  failure,
  object,
  positive,
  Problem,
  type Options,
  type RecordData,
  type Result,
} from '../result'
import { protocolError, type Client } from './client'
import type { prepareInputs } from './inputs'
import { isId } from './types'

export function offsetHint(offset: unknown, named: boolean, interrupted = false) {
  const resume = named ? '--offset ' + offset : '"offset":' + offset + ' in --query'
  const action = interrupted ? 'Continue with ' : 'Run with --all or continue with '
  return action + resume + '. Keep the same filters.'
}

// This endpoint returns an object, unlike the cursor lists. Preserve its data
// shape and apply --fields only after joining the validated pages.
export async function roadmapPages(
  client: Client,
  path: string,
  { query, validation }: Awaited<ReturnType<typeof prepareInputs>>,
  opts: Options
): Promise<Result> {
  const max = positive(opts.maxPages, 100, 1000, 'max-pages')
  const items: RecordData[] = []
  const ids = new Set<string>()
  let offset = Number(query.offset ?? 0)
  let pages = 0
  let size = 0
  let last: RecordData = {}
  let data: RecordData = {}
  const finish = (error?: Problem, restart = false): Result => {
    const { hasMore, total } = data
    const pagination = {
      mode: 'offset',
      pages,
      total,
      hasMore,
      nextOffset: hasMore && !restart ? offset : null,
    }
    return {
      data,
      meta: { ...last, pages, pagination, complete: !error && !hasMore },
      ...(error ? { exit: 11, error: error.toJSON() } : {}),
    }
  }
  const changed = (message: string) => {
    const error = new Problem('incomplete_results', message + ' Restart the list.', 11)
    if (!pages) throw error
    return finish(error, true)
  }
  for (;;) {
    try {
      const reply = await client.request(path, { query, validation })
      if (!object(reply.data)) throw protocolError()
      const { items: rows, total, hasMore } = reply.data
      if (
        !Array.isArray(rows) ||
        rows.length > Number(query.limit ?? 20) ||
        typeof total !== 'number' ||
        !Number.isSafeInteger(total) ||
        total < 0 ||
        typeof hasMore !== 'boolean'
      )
        throw protocolError()
      const next = offset + rows.length
      const moreExpected = next < total
      if (
        (pages && data.total !== total) ||
        (!rows.length && (pages > 0 || hasMore)) ||
        (rows.length && next > total) ||
        hasMore !== moreExpected
      )
        return changed('The roadmap count or page changed.')
      for (const row of rows) {
        if (!object(row) || !isId(row.id, 'post')) throw protocolError()
        if (ids.has(row.id)) return changed('A roadmap post repeated.')
        ids.add(row.id)
      }
      size += Buffer.byteLength(JSON.stringify(rows))
      if (size > 32 * 1024 * 1024)
        throw new Problem(
          'incomplete_results',
          'The result exceeds 32 MiB. Use a smaller selection.'
        )
      items.push(...rows)
      data = { ...reply.data, items }
      last = { ...reply.meta }
      pages++
      offset = next
      // A saved offset can become stale between separate CLI runs. Preserve
      // the server's empty result and total, but do not certify the export.
      if (offset > total) return changed('The starting offset is past the current roadmap total.')
      if (!hasMore || !opts.all) return finish()
      if (pages >= max)
        return finish(
          new Problem(
            'incomplete_results',
            'Reached --max-pages. Continue from offset ' + next + ' with the same filters.'
          )
        )
      query.offset = String(next)
      validation.labels.delete('offset')
    } catch (error) {
      if (!pages) throw error
      return finish(failure(error))
    }
  }
}
