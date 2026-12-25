import { z } from 'zod'
import { MAX_TRUSTED_SENDERS, normalizeTrustedSenderEntry } from '@/lib/shared/trusted-senders'

export const spamFilterUpdate = z
  .strictObject({
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    trustedSenders: z
      .array(
        z
          .string()
          .max(320)
          .refine(
            (value) => normalizeTrustedSenderEntry(value) !== null,
            'Use an email address or domain.'
          )
      )
      .max(MAX_TRUSTED_SENDERS)
      .optional(),
    aiClassifier: z.boolean().optional(),
  })
  .refine(
    (data) => data.trustedSenders !== undefined || data.aiClassifier !== undefined,
    'Provide trustedSenders or aiClassifier.'
  )
