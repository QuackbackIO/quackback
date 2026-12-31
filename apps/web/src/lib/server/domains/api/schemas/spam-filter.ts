import { resource } from './resource'
import { conflictErrors } from './errors'
import { spamFilterUpdate } from '../spam-filter-contract'
import { z } from 'zod'
const spamFilter = z.object({
  revision: z.string(),
  trustedSenders: z.array(z.string()),
  aiClassifier: z.boolean(),
})

resource('/settings/email/spam-filter', 'Email', {
  get: {
    summary: 'Read trusted senders, the AI classifier switch and a revision for the next edit',
    data: spamFilter,
  },
  put: {
    summary: 'Replace reviewed trusted senders or update AI spam classification',
    description:
      'Obtain revision with GET. Pass the whole trustedSenders list to replace it, [] to clear. Omitted fields are unchanged. Send addresses via --data @file or stdin.',
    body: spamFilterUpdate,
    errors: conflictErrors('STALE_REVIEW'),
    data: spamFilter,
  },
})
