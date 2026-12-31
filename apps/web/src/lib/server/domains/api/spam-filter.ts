import type { z } from 'zod'
import { requireSettings } from '../settings/settings.helpers'
import {
  parseSpamFilterConfig,
  updateSpamFilterConfig,
  spamFilterRevision,
  type SpamFilterConfig,
} from '../settings/settings.spam'
import type { spamFilterUpdate } from './spam-filter-contract'

function reviewed(config: SpamFilterConfig) {
  return { ...config, revision: spamFilterRevision(config) }
}

export async function readSpamFilter() {
  return reviewed(parseSpamFilterConfig((await requireSettings()).spamFilterConfig))
}

export async function setSpamFilter(input: z.infer<typeof spamFilterUpdate>) {
  return reviewed(await updateSpamFilterConfig(input))
}
