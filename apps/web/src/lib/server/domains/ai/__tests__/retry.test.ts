/**
 * Tests for retry utility with exponential backoff.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { withRetry, isRetryableError } from '../retry'
import { lines } from './capture-logs'

vi.mock('@/lib/server/logger', () => import('./capture-logs'))

describe('retry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('withRetry', () => {
    it('should return { result, retryCount: 0 } on first success', async () => {
      const fn = vi.fn().mockResolvedValue('hello')

      const out = await withRetry(fn)

      expect(out).toEqual({ result: 'hello', retryCount: 0 })
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('should retry on retryable error and return final retryCount', async () => {
      const fn = vi
        .fn()
        .mockRejectedValueOnce(new Error('429 rate limit'))
        .mockRejectedValueOnce(new Error('429 rate limit'))
        .mockResolvedValue('ok')

      const out = await withRetry(fn, { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5 })

      expect(out).toEqual({ result: 'ok', retryCount: 2 })
      expect(fn).toHaveBeenCalledTimes(3)
    })

    it('retries on the original message but only logs provider diagnostics', async () => {
      const error = Object.assign(new Error('429 private-prompt'), {
        status: 429,
        code: 'rate_limit_exceeded',
        requestID: 'req_0123456789abcdef0123456789abcdef',
        error: { message: 'private-body' },
      })
      const fn = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('ok')
      expect(await withRetry(fn, { maxDelayMs: 1 })).toEqual({ result: 'ok', retryCount: 1 })
      expect(lines.join()).not.toContain('private-')
      expect(JSON.parse(lines[0])).toMatchObject({
        attempt: 1,
        ai_error: {
          class: 'rate_limited',
          status: 429,
          code: 'rate_limit_exceeded',
          request_id: error.requestID,
        },
      })
    })

    it('should attach retryCount to error on final failure', async () => {
      const fn = vi.fn().mockRejectedValue(new Error('500 internal server error'))

      let caughtError: (Error & { retryCount?: number }) | undefined
      try {
        await withRetry(fn, { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 })
      } catch (e) {
        caughtError = e as Error & { retryCount?: number }
      }

      expect(caughtError).toBeDefined()
      expect(caughtError!.retryCount).toBe(2)
      expect(fn).toHaveBeenCalledTimes(3) // initial + 2 retries
    })

    it('should not retry non-retryable errors', async () => {
      const fn = vi.fn().mockRejectedValue(new Error('Invalid JSON'))

      let caughtError: (Error & { retryCount?: number }) | undefined
      try {
        await withRetry(fn, { maxRetries: 3, baseDelayMs: 1 })
      } catch (e) {
        caughtError = e as Error & { retryCount?: number }
      }

      expect(caughtError).toBeDefined()
      expect(caughtError!.retryCount).toBe(0)
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('should respect maxRetries option', async () => {
      const fn = vi.fn().mockRejectedValue(new Error('ECONNRESET'))

      await expect(withRetry(fn, { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 })).rejects.toThrow(
        'ECONNRESET'
      )

      expect(fn).toHaveBeenCalledTimes(2) // initial + 1 retry
    })

    it('aborting during backoff rejects promptly and does not re-dial', async () => {
      const controller = new AbortController()
      // Every attempt is retryable, so without the abort this would re-dial up
      // to maxRetries times. The signal fires while the first backoff sleep is
      // pending: the sleep must reject and no second call may happen.
      const fn = vi.fn().mockImplementation(() => {
        // Abort as soon as the first attempt has failed and we are about to
        // sleep. Scheduling on a microtask keeps this after the throw.
        queueMicrotask(() => controller.abort())
        return Promise.reject(new Error('429 rate limit'))
      })

      let caught: (Error & { retryCount?: number }) | undefined
      try {
        await withRetry(fn, {
          maxRetries: 3,
          baseDelayMs: 10_000,
          maxDelayMs: 10_000,
          signal: controller.signal,
        })
      } catch (e) {
        caught = e as Error & { retryCount?: number }
      }

      expect(caught).toBeDefined()
      // Only the first dial ran; the backoff was aborted before a re-dial.
      expect(fn).toHaveBeenCalledTimes(1)
      // The accumulated retry count rides the escaping error for the usage log.
      expect(caught!.retryCount).toBe(1)
    })

    it('rejects immediately when the signal is already aborted at backoff time', async () => {
      const controller = new AbortController()
      controller.abort()
      const fn = vi.fn().mockRejectedValue(new Error('503 service unavailable'))

      await expect(
        withRetry(fn, { maxRetries: 3, baseDelayMs: 1, signal: controller.signal })
      ).rejects.toThrow()
      expect(fn).toHaveBeenCalledTimes(1)
    })
  })

  describe('isRetryableError', () => {
    it.each([
      'ECONNRESET',
      'ETIMEDOUT',
      '429 Too Many Requests',
      'rate limit exceeded',
      '500 Internal Server Error',
      '502 Bad Gateway',
      '503 Service Unavailable',
      'InferenceUpstreamError: model timeout',
    ])('should treat "%s" as retryable', (msg) => {
      expect(isRetryableError(new Error(msg))).toBe(true)
    })

    it.each([
      'Invalid JSON',
      'Missing required field',
      'Unauthorized',
      '400 invalid model ID',
      '401 incorrect api key provided',
      '403 forbidden',
      '404 model not found',
      '422 unprocessable entity',
    ])('should treat "%s" as non-retryable', (msg) => {
      expect(isRetryableError(new Error(msg))).toBe(false)
    })

    it('should not retry 400 even when message also mentions retryable tokens', () => {
      // Some providers wrap 400s in noisy strings that brush against the
      // retryable pattern; the explicit 4xx check must win.
      expect(isRetryableError(new Error('400 invalid model ID (upstream rate limit hint)'))).toBe(
        false
      )
    })
  })

  describe('withRetry — 4xx', () => {
    it('does not retry 400 errors', async () => {
      const fn = vi.fn().mockRejectedValue(new Error('400 invalid model ID'))

      await expect(withRetry(fn, { maxRetries: 5, baseDelayMs: 1 })).rejects.toThrow(
        '400 invalid model ID'
      )
      expect(fn).toHaveBeenCalledTimes(1)
    })
  })
})
