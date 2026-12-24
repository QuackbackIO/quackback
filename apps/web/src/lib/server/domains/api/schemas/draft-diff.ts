import { resource } from './resource'
import { reviewErrors } from './imports'
import { draftDiffQuery } from '../review-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const version = z.object({ title: z.string(), content: z.string() })

resource('/imports/plans/{planId}/diff', 'Imports', {
  get: {
    summary: 'Compare an unchanged draft with its staged source text',
    description:
      'Only the key that staged the review can inspect this text. Internal links in the source have not yet been rewritten.',
    query: draftDiffQuery,
    errors: reviewErrors,
    data: z.object({
      planId: id,
      workspaceId: id,
      snapshot: z.string(),
      record: z.number().int(),
      articleId: id,
      before: version,
      source: version,
    }),
  },
})
