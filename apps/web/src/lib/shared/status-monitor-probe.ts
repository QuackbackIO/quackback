/**
 * Input for a one-off monitor probe (Test now on the monitor form). The probe
 * client re-checks everything here and more (header names and values, reserved
 * headers, body bytes, URL, port and address), so these bounds only keep the
 * request small.
 */
import { z } from 'zod'

const statusExpectationSchema = z.union([
  z.number().int().min(100).max(599),
  z.enum(['1xx', '2xx', '3xx', '4xx', '5xx']),
])

export const monitorProbeInputSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  method: z.enum(['GET', 'HEAD', 'POST']).optional(),
  headers: z
    .array(
      z.object({
        name: z.string().min(1).max(128),
        value: z.string().max(4096),
        secret: z.boolean().optional(),
      })
    )
    .max(20)
    .optional(),
  body: z.string().max(16_384).optional(),
  expectedStatus: z.array(statusExpectationSchema).max(20).optional(),
  keyword: z
    .object({
      text: z.string().min(1).max(512),
      mode: z.enum(['present', 'absent']),
      caseInsensitive: z.boolean().optional(),
    })
    .optional(),
  followRedirects: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(30_000).optional(),
})

export type MonitorProbeInput = z.infer<typeof monitorProbeInputSchema>
