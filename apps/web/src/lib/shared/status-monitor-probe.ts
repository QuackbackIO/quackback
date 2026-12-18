/**
 * Input for a one-off monitor probe (Test now on the monitor form), for each
 * checked type the prober runs. The probe clients re-check everything here
 * and more (header names and values, reserved headers, body bytes, URL, host,
 * port, resolver and address), so these bounds only keep the request small.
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

/** The record types a DNS check can resolve. */
export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'] as const
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number]

/** A Port check: a TCP connection to host:port, optionally with TLS. */
export const portProbeInputSchema = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  tls: z.boolean().optional(),
  timeoutMs: monitorProbeInputSchema.shape.timeoutMs,
})

export const dnsExpectedAnswerSchema = z.object({
  mode: z.enum(['contains', 'equals']),
  value: z.string().trim().min(1).max(512),
})
export type DnsExpectedAnswer = z.infer<typeof dnsExpectedAnswerSchema>

/** A DNS check: resolve a name for a record type, optionally matching an answer. */
export const dnsProbeInputSchema = z.object({
  host: z.string().trim().min(1).max(253),
  recordType: z.enum(DNS_RECORD_TYPES),
  /** An IP address to ask; null or absent uses the system resolver. */
  resolver: z.string().trim().min(1).max(64).nullable().optional(),
  expectedAnswer: dnsExpectedAnswerSchema.nullable().optional(),
  timeoutMs: monitorProbeInputSchema.shape.timeoutMs,
})

export type PortProbeInput = z.infer<typeof portProbeInputSchema>
export type DnsProbeInput = z.infer<typeof dnsProbeInputSchema>

/**
 * Test now's input: an HTTP(S) or Keyword check (no `type`, or `http`), a
 * Port check or a DNS check.
 */
export const monitorTestInputSchema = z.union([
  monitorProbeInputSchema.extend({ type: z.literal('http').optional() }),
  portProbeInputSchema.extend({ type: z.literal('port') }),
  dnsProbeInputSchema.extend({ type: z.literal('dns') }),
])

export type MonitorTestInput = z.infer<typeof monitorTestInputSchema>
