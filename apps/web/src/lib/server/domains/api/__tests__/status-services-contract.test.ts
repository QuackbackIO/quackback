/**
 * Status services/components OpenAPI contract (STATUS-ADMIN-REDESIGN-SPEC.md
 * §4 Phase 6 / §3 D4): `/status/services*` is the current public naming,
 * `/status/components*` keeps working but is marked deprecated.
 */
import { describe, expect, it } from 'vitest'
import '../schemas'
import { generateOpenAPISpec } from '../openapi'

describe('status services/components OpenAPI contract', () => {
  const spec = generateOpenAPISpec()

  it('registers the new /status/services paths', () => {
    expect(spec.paths).toHaveProperty('/status/services')
    expect(spec.paths).toHaveProperty('/status/services/{serviceId}')

    const collection = spec.paths?.['/status/services'] as Record<string, unknown>
    expect(collection).toHaveProperty('get')
    expect(collection).toHaveProperty('post')

    const detail = spec.paths?.['/status/services/{serviceId}'] as Record<string, unknown>
    expect(detail).toHaveProperty('get')
    expect(detail).toHaveProperty('patch')
  })

  it('keeps /status/components paths registered but marks them deprecated', () => {
    const collection = spec.paths?.['/status/components'] as Record<
      string,
      { deprecated?: boolean; description?: string }
    >
    const detail = spec.paths?.['/status/components/{componentId}'] as Record<
      string,
      { deprecated?: boolean; description?: string }
    >

    expect(collection.get?.deprecated).toBe(true)
    expect(collection.post?.deprecated).toBe(true)
    expect(detail.get?.deprecated).toBe(true)
    expect(detail.patch?.deprecated).toBe(true)

    // Deprecation description points readers at the replacement paths.
    expect(collection.get?.description).toContain('/status/services')
    expect(detail.patch?.description).toContain('/status/services')
  })

  it('does not mark the new /status/services paths deprecated', () => {
    const collection = spec.paths?.['/status/services'] as Record<string, { deprecated?: boolean }>
    const detail = spec.paths?.['/status/services/{serviceId}'] as Record<
      string,
      { deprecated?: boolean }
    >

    expect(collection.get?.deprecated).toBeUndefined()
    expect(collection.post?.deprecated).toBeUndefined()
    expect(detail.get?.deprecated).toBeUndefined()
    expect(detail.patch?.deprecated).toBeUndefined()
  })

  it('components and services share the same component schema (payload keys unchanged)', () => {
    const componentsBody = JSON.stringify(spec.paths?.['/status/components/{componentId}'])
    const servicesBody = JSON.stringify(spec.paths?.['/status/services/{serviceId}'])

    for (const key of ['groupId', 'segmentIds', 'showUptime']) {
      const inComponents = componentsBody.includes(key)
      const inServices = servicesBody.includes(key)
      expect(inComponents).toBe(inServices)
    }
  })

  it('registers /status/monitors as the main resource, with DELETE', () => {
    const collection = spec.paths?.['/status/monitors'] as Record<string, { deprecated?: boolean }>
    const detail = spec.paths?.['/status/monitors/{monitorId}'] as Record<
      string,
      { deprecated?: boolean }
    >
    expect(Object.keys(collection).sort()).toEqual(['get', 'post'])
    expect(Object.keys(detail).sort()).toEqual(['delete', 'get', 'patch'])
    expect(collection.get?.deprecated).toBeUndefined()
    expect(detail.patch?.deprecated).toBeUndefined()
  })

  it('documents the monitor keys, the hidden filter and a write-only secret', () => {
    const body = JSON.stringify(spec.paths?.['/status/monitors/{monitorId}'])
    for (const key of [
      'checkType',
      'visibility',
      'publicName',
      'checkConfig',
      'secretHeaderNames',
    ]) {
      expect(body).toContain(key)
    }
    const list = JSON.stringify(spec.paths?.['/status/monitors'])
    expect(list).toContain('include=hidden')
    expect(list).toContain('secretHeaders')
  })

  it("registers a monitor's downtimes and the person actions on them, each needing status_page.publish", () => {
    const methods: Record<string, string[]> = {
      '/status/monitors/{monitorId}/downtimes': ['get'],
      '/status/downtimes/{downtimeId}/post': ['post'],
      '/status/downtimes/{downtimeId}/past-incident': ['post'],
      '/status/downtimes/{downtimeId}/snooze': ['post'],
      '/status/downtimes/{downtimeId}/dismiss': ['post', 'delete'],
    }
    for (const [path, verbs] of Object.entries(methods)) {
      const item = spec.paths?.[path] as Record<string, { description?: string }> | undefined
      expect(item, path).toBeDefined()
      for (const verb of verbs) {
        expect(item?.[verb]?.description, `${verb} ${path}`).toContain('status_page.publish')
      }
    }
    expect(JSON.stringify(spec.paths?.['/status/downtimes/{downtimeId}/post'])).toContain(
      'ALREADY_POSTED'
    )
    // No person is looking: both posts go through the unattended post guard.
    for (const path of [
      '/status/downtimes/{downtimeId}/post',
      '/status/downtimes/{downtimeId}/past-incident',
    ]) {
      const described = JSON.stringify(spec.paths?.[path])
      expect(described, path).toContain('unattended post guard')
      expect(described, path).toContain('BLOCKED')
      expect(described, path).not.toContain('skips the unattended post guard')
    }
  })
})
