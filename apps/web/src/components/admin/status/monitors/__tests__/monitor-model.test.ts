import { describe, expect, it } from 'vitest'
import type { StatusComponentAdmin, StatusMonitorHealth } from '@/lib/client/queries/status'
import {
  buildMonitorList,
  checkChanges,
  downtimeOutcome,
  durationParts,
  emptyMonitorForm,
  formFromComponent,
  inboundMappingFromForm,
  intervalChoices,
  monitorEdits,
  moveInContainer,
  parseExpectedStatus,
  testInputFromForm,
  toSavePayload,
  validateMonitorForm,
} from '../monitor-model'

function component(id: string, over: Partial<StatusComponentAdmin> = {}): StatusComponentAdmin {
  return {
    id,
    groupId: null,
    name: id,
    description: null,
    status: 'operational',
    position: 0,
    showUptime: true,
    segmentIds: [],
    checkType: 'http',
    visibility: 'everyone',
    publicName: null,
    pausedAt: null,
    intervalSeconds: 60,
    publishMode: 'confirm_first',
    downStatus: 'major_outage',
    escalationMinutes: 10,
    slowThresholdMs: null,
    slowAsDegraded: false,
    showResponseTime: false,
    checkSources: null,
    downQuorum: null,
    checkConfig: { url: 'https://example.com', secretHeaderNames: [] },
    graceSeconds: null,
    ...over,
  } as StatusComponentAdmin
}

function health(id: string, state: StatusMonitorHealth['state']): StatusMonitorHealth {
  return {
    componentId: id,
    state,
    since: null,
    lastCheckedAt: null,
    lastLatencyMs: null,
    lastError: null,
    lastPingAt: null,
    openDowntime: null,
    uptime24h: 1,
    hours24h: [],
  } as unknown as StatusMonitorHealth
}

const names = (rows: { component: { id: string } }[]) => rows.map((r) => r.component.id)

describe('the Monitors list', () => {
  const data = {
    groups: [
      { id: 'g-core', name: 'Core', components: [component('api'), component('web')] },
      {
        id: 'g-checkout',
        name: 'Checkout',
        components: [component('pay'), component('cart'), component('hooks')],
      },
    ],
    ungrouped: [
      component('desk', { checkType: 'manual' }),
      component('staging', { pausedAt: new Date() }),
    ],
  }
  const states = [
    health('api', 'up'),
    health('web', 'up'),
    health('pay', 'up'),
    health('cart', 'down'),
    health('hooks', 'pending'),
    health('staging', 'paused'),
  ]

  it('pins Down monitors above the table', () => {
    expect(names(buildMonitorList(data, states, '').pinned)).toEqual(['cart'])
  })

  it('keeps the page order of groups and rows, so they can be dragged', () => {
    const { sections } = buildMonitorList(data, states, '')
    expect(sections.map((s) => s.group?.name ?? null)).toEqual(['Core', 'Checkout', null])
    expect(names(sections[1].rows)).toEqual(['pay', 'cart', 'hooks'])
  })

  it('folds a group with every monitor up, and never one with a problem', () => {
    const { sections } = buildMonitorList(data, states, '')
    expect(sections.find((s) => s.group?.id === 'g-core')?.foldable).toBe(true)
    expect(sections.find((s) => s.group?.id === 'g-checkout')?.foldable).toBe(false)
    // Paused is not healthy.
    expect(sections.find((s) => s.group === null)?.foldable).toBe(false)
  })

  it('counts a manual monitor that is not Operational as a problem', () => {
    const list = buildMonitorList(
      {
        groups: [
          {
            id: 'g',
            name: 'G',
            components: [
              component('a'),
              component('m', { checkType: 'manual', status: 'partial_outage' }),
            ],
          },
        ],
        ungrouped: [],
      },
      [health('a', 'up')],
      ''
    )
    expect(list.sections[0].foldable).toBe(false)
    expect(names(list.sections[0].rows)).toEqual(['a', 'm'])
  })

  it('does not fold while searching, and drops groups with no match', () => {
    const { sections } = buildMonitorList(data, states, 'api')
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ group: { id: 'g-core' }, foldable: false })
    expect(names(sections[0].rows)).toEqual(['api'])
  })

  it('counts Up, Down, Paused and Manual, and reads a checked monitor with no health as Pending', () => {
    const { counts } = buildMonitorList(data, states.slice(0, 4), '')
    expect(counts).toEqual({ up: 3, down: 1, paused: 1, manual: 1 })
  })
})

describe('moving a monitor', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  it('takes the place of the row it is dropped on, up or down', () => {
    expect(moveInContainer(list, 'a', 'c')).toEqual(['b', 'c', 'a', 'd'])
    expect(moveInContainer(list, 'd', 'b')).toEqual(['a', 'd', 'b', 'c'])
  })
  it('goes to the end when dropped on a header, or from another group', () => {
    expect(moveInContainer(list, 'b', null)).toEqual(['a', 'c', 'd', 'b'])
    expect(moveInContainer(list, 'x', 'b')).toEqual(['a', 'x', 'b', 'c', 'd'])
  })
})

describe('downtime outcomes', () => {
  it.each([
    [{ endedAt: null, state: 'not_posted', endReason: null }, 'ongoing_not_posted'],
    [{ endedAt: null, state: 'posted', endReason: null }, 'ongoing_posted'],
    [{ endedAt: 'x', state: 'posted', endReason: 'recovered' }, 'posted'],
    [{ endedAt: 'x', state: 'dismissed', endReason: 'recovered' }, 'dismissed'],
    [{ endedAt: 'x', state: 'not_posted', endReason: 'recovered' }, 'recovered'],
    [{ endedAt: 'x', state: 'not_posted', endReason: 'paused' }, 'paused'],
  ] as const)('%o is %s', (d, outcome) => {
    expect(downtimeOutcome(d)).toBe(outcome)
  })

  it('names durations in the largest whole unit', () => {
    expect(durationParts(40_000)).toEqual({ value: 40, unit: 'second' })
    expect(durationParts(17 * 60_000 + 5_000)).toEqual({ value: 17, unit: 'minute' })
    expect(durationParts(3 * 3_600_000)).toEqual({ value: 3, unit: 'hour' })
    expect(durationParts(2 * 86_400_000)).toEqual({ value: 2, unit: 'day' })
  })
})

describe('the monitor form', () => {
  it('offers intervals from the plan floor up, keeping a stored one below it', () => {
    expect(intervalChoices(60)[0]).toBe(60)
    expect(intervalChoices(60, 30)[0]).toBe(30)
  })

  it('parses expected codes', () => {
    expect(parseExpectedStatus('2xx, 301')).toEqual(['2xx', 301])
    expect(parseExpectedStatus('ok')).toBeNull()
  })

  it('refuses a reserved request header before testing or saving', () => {
    const draft = { ...emptyMonitorForm(60), name: 'API', url: 'https://example.com' }
    for (const name of ['Host', 'Content-Length', 'User-Agent', 'bad header']) {
      const input = { ...draft, headers: [{ name, value: 'test' }] }
      expect(validateMonitorForm(input, 60)).toEqual([{ field: 'headers', code: 'invalid' }])
      expect(testInputFromForm(input)).toBeNull()
    }
  })

  it('asks for a name and a URL, and a keyword on a Keyword monitor', () => {
    const values = { ...emptyMonitorForm(60), type: 'keyword' as const }
    expect(validateMonitorForm(values, 60).map((e) => `${e.field}:${e.code}`)).toEqual([
      'name:required',
      'url:required',
      'keywordText:required',
    ])
    expect(
      validateMonitorForm({ ...values, name: 'API', url: 'example.com', keywordText: 'ok' }, 60)
    ).toEqual([{ field: 'url', code: 'invalid' }])
  })

  it('needs no URL on a Heartbeat or Manual monitor', () => {
    for (const type of ['heartbeat', 'manual'] as const) {
      expect(validateMonitorForm({ ...emptyMonitorForm(60), type, name: 'Job' }, 60)).toEqual([])
    }
  })

  it('holds a shown escalation window to two intervals', () => {
    const values = {
      ...emptyMonitorForm(60),
      name: 'API',
      url: 'https://example.com',
      intervalSeconds: 600,
      visibility: 'everyone' as const,
      escalationMinutes: 10,
    }
    expect(validateMonitorForm(values, 60)).toEqual([
      { field: 'escalationMinutes', code: 'too_short', minimum: 20 },
    ])
    // Hidden: the window is not shown, so it is raised on save instead.
    const hidden = { ...values, visibility: 'hidden' as const }
    expect(validateMonitorForm(hidden, 60)).toEqual([])
    expect(toSavePayload(hidden, null, 60).monitor.escalationMinutes).toBe(20)
  })

  it('asks for a segment when shown to segments', () => {
    const values = { ...emptyMonitorForm(60), type: 'manual' as const, name: 'A' }
    expect(validateMonitorForm({ ...values, visibility: 'segments' }, 60)).toEqual([
      { field: 'segmentIds', code: 'required' },
    ])
  })

  it('sends no check and no grace for a Manual monitor', () => {
    const payload = toSavePayload(
      { ...emptyMonitorForm(60), type: 'manual', name: 'Desk', visibility: 'everyone' },
      null,
      60
    )
    expect(payload.monitor).toEqual({
      checkType: 'manual',
      visibility: 'everyone',
      publicName: null,
    })
  })

  it('sends the response time chart switch when it changes, and only for a probed check', () => {
    const base = { ...emptyMonitorForm(60), name: 'API', url: 'https://example.com' }
    // Off is the default, so a new monitor leaves it out until it is turned on.
    expect(toSavePayload(base, null, 60).monitor.showResponseTime).toBeUndefined()
    expect(
      toSavePayload({ ...base, showResponseTime: true }, null, 60).monitor.showResponseTime
    ).toBe(true)

    const stored = component('api', {
      checkConfig: { url: 'https://example.com', secretHeaderNames: [] },
      showResponseTime: true,
    })
    const values = formFromComponent(stored, 60)
    expect(values.showResponseTime).toBe(true)
    expect(toSavePayload(values, stored, 60).monitor.showResponseTime).toBeUndefined()
    expect(
      toSavePayload({ ...values, showResponseTime: false }, stored, 60).monitor.showResponseTime
    ).toBe(false)
    // A switch to a type with no response time turns it off.
    expect(
      toSavePayload({ ...values, type: 'heartbeat' }, stored, 60).monitor.showResponseTime
    ).toBe(false)
  })

  it('sends a grace period only for a Heartbeat', () => {
    const payload = toSavePayload(
      { ...emptyMonitorForm(60), type: 'heartbeat', name: 'Job', graceSeconds: 300 },
      null,
      60
    )
    expect(payload.monitor.graceSeconds).toBe(300)
    expect(payload.monitor.check).toBeUndefined()
  })

  it('leaves the check out of an edit that does not change it, and keeps fields it does not show', () => {
    const stored = component('api', {
      checkConfig: {
        url: 'https://example.com',
        method: 'POST',
        body: '{}',
        timeoutMs: 10_000,
        certExpiryWarnDays: [14, 3],
        secretHeaderNames: ['Authorization'],
      },
    })
    const values = formFromComponent(stored, 60)
    expect(toSavePayload(values, stored, 60).monitor.check).toBeUndefined()
    expect(toSavePayload(values, stored, 60).monitor.secretHeaders).toBeUndefined()

    const moved = toSavePayload({ ...values, url: 'https://example.com/health' }, stored, 60)
    expect(moved.monitor.check).toMatchObject({
      url: 'https://example.com/health',
      method: 'POST',
      body: '{}',
    })
  })

  it('leaves an unchanged interval, escalation and grace out of an edit', () => {
    // A stored interval under a floor that rose since must not refuse a rename.
    const stored = component('api', { intervalSeconds: 30 })
    const renamed = toSavePayload({ ...formFromComponent(stored, 60), name: 'New' }, stored, 60)
    expect(renamed.monitor.intervalSeconds).toBeUndefined()
    expect(renamed.monitor.escalationMinutes).toBeUndefined()

    const job = component('job', { checkType: 'heartbeat', checkConfig: null, graceSeconds: 90 })
    const values = formFromComponent(job, 60)
    expect(toSavePayload(values, job, 60).monitor.graceSeconds).toBeUndefined()
    expect(values.graceSeconds).toBe(90)
    expect(toSavePayload({ ...values, graceSeconds: 120 }, job, 60).monitor.graceSeconds).toBe(120)
    expect(toSavePayload({ ...values, intervalSeconds: 600 }, job, 60).monitor).toMatchObject({
      intervalSeconds: 600,
      escalationMinutes: 10,
    })
  })

  it('keeps an automatic grace period automatic when the interval changes', () => {
    const job = component('job', {
      checkType: 'heartbeat',
      checkConfig: null,
      graceSeconds: 60,
      automaticGrace: true,
    })
    const values = formFromComponent(job, 60)
    expect(values.graceSeconds).toBeNull()
    expect(
      toSavePayload({ ...values, intervalSeconds: 3600 }, job, 60).monitor.graceSeconds
    ).toBeUndefined()
    expect(toSavePayload({ ...values, graceSeconds: 60 }, job, 60).monitor.graceSeconds).toBe(60)
  })

  it('sends a stored secret header by name to keep it, and a new one with its value', () => {
    const stored = component('api', {
      checkConfig: { url: 'https://example.com', secretHeaderNames: ['Authorization'] },
    })
    const values = formFromComponent(stored, 60)
    const touched = {
      ...values,
      secretHeadersTouched: true,
      secretHeaders: [...values.secretHeaders, { name: 'X-Key', value: 's3cret', stored: false }],
    }
    expect(toSavePayload(touched, stored, 60).monitor.secretHeaders).toEqual([
      { name: 'Authorization' },
      { name: 'X-Key', value: 's3cret' },
    ])
    expect(
      validateMonitorForm(
        { ...touched, secretHeaders: [{ name: 'X-New', value: '', stored: false }] },
        60
      )
    ).toEqual([{ field: 'secretHeaders', code: 'value_required', name: 'X-New' }])
  })

  it('accounts for retained credentials when switching a push monitor back to a website', () => {
    const original = component('api', {
      checkType: 'heartbeat',
      checkConfig: null,
      retainedHttpAuth: { origin: 'https://example.com', secretHeaderNames: ['Authorization'] },
    })
    const values = {
      ...formFromComponent(original, 60),
      type: 'http' as const,
      url: 'https://example.com/status',
    }
    expect(testInputFromForm(values, original)).toMatchObject({
      monitorId: original.id,
      retainedSecretHeaders: ['Authorization'],
    })
    values.url = 'https://example.org/health'
    expect(testInputFromForm(values, original)).toBeNull()
    expect(validateMonitorForm(values, 60, original)).toContainEqual({
      field: 'secretHeaders',
      code: 'value_required',
      name: 'Authorization',
    })
  })

  it('tests the saved body, redirects, case, exact timeout and only the retained credentials', () => {
    const stored = component('shop', {
      checkType: 'keyword',
      checkConfig: {
        url: 'https://shop.example.org/health',
        method: 'POST',
        body: '{"service":"web"}',
        followRedirects: false,
        timeoutMs: 1755,
        secretHeaderNames: ['Authorization', 'X-Old'],
        keyword: { mode: 'present', text: 'OK', caseInsensitive: false },
      },
    })
    const original = formFromComponent(stored, 60)
    expect(checkChanges(stored, { ...original, name: 'Renamed', certWarn: true }, 60)).toBe(false)
    const next = {
      ...original,
      secretHeaders: [original.secretHeaders[0]!],
      secretHeadersTouched: true,
    }
    expect(checkChanges(stored, next, 60)).toBe(true)
    expect(testInputFromForm(next, stored)).toMatchObject({
      method: 'POST',
      body: '{"service":"web"}',
      followRedirects: false,
      timeoutMs: 1755,
      keyword: { text: 'OK', caseInsensitive: false },
      monitorId: 'shop',
      retainedSecretHeaders: ['Authorization'],
    })
    expect(toSavePayload(next, stored, 60).monitor.secretHeaders).toEqual([
      { name: 'Authorization' },
    ])
    expect(testInputFromForm({ ...next, url: 'https://another.example.org/' }, stored)).toBeNull()
    const changed = { ...next, url: 'https://shop.example.org/alive' }
    expect(toSavePayload(changed, stored, 60).monitor.check).toMatchObject({
      body: '{"service":"web"}',
      followRedirects: false,
      timeoutMs: 1755,
      keyword: { text: 'OK', caseInsensitive: false },
    })
  })

  it('keeps literal keyword spacing and explicit API defaults on test and rename', () => {
    const stored = component('api', {
      checkType: 'keyword',
      checkConfig: {
        url: 'https://shop.example.org/health',
        keyword: { mode: 'present', text: ' OK ', caseInsensitive: false },
        headers: [],
        expectedStatus: [],
        secretHeaderNames: [],
      },
    })
    const values = { ...formFromComponent(stored, 60), name: 'Health' }
    expect(testInputFromForm(values, stored)).toMatchObject({ keyword: { text: ' OK ' } })
    expect(toSavePayload(values, stored, 60).monitor.check).toBeUndefined()
    const changed = { ...values, keywordText: 'OK' }
    expect(checkChanges(stored, changed, 60)).toBe(true)
    expect(toSavePayload(changed, stored, 60).monitor.check).toMatchObject({
      keyword: { text: 'OK' },
      expectedStatus: [],
    })
  })

  it('does not overwrite recovery recipients when linked teams differ only in order', () => {
    const stored = component('api', {
      downAlertRecipients: ['principal_a', 'principal_b'],
      upAlertRecipients: ['principal_b', 'principal_a'],
    })
    const values = formFromComponent(stored, 60)
    const linked = { ...values, upAlerts: values.downAlerts }
    expect(toSavePayload(linked, stored, 60).monitor.upAlertRecipients).toBeUndefined()
  })

  it('does not republish a service or overwrite policy when only its name changed', () => {
    const original = component('checkout', { visibility: 'everyone', publicName: 'Payment' })
    const values = { ...formFromComponent(original, 60), name: 'Payment API' }
    expect(monitorEdits(toSavePayload(values, original, 60), original)).toEqual({
      id: 'checkout',
      name: 'Payment API',
      monitor: {},
    })
    values.visibility = 'segments'
    values.segmentIds = ['vip']
    expect(monitorEdits(toSavePayload(values, original, 60), original)).toMatchObject({
      segmentIds: ['vip'],
      monitor: { visibility: 'segments' },
    })
  })

  it('clears segments when shown to everyone', () => {
    const values = {
      ...emptyMonitorForm(60),
      type: 'manual' as const,
      name: 'A',
      segmentIds: ['s'],
      visibility: 'everyone' as const,
    }
    expect(toSavePayload(values, null, 60).segmentIds).toEqual([])
    expect(toSavePayload({ ...values, visibility: 'hidden' }, null, 60).segmentIds).toEqual(['s'])
  })

  it('reads Down and Up alert recipients as everyone, chosen or off, and saves them back', () => {
    const stored = component('api', {
      downAlertRecipients: ['principal_a'],
      upAlertRecipients: [],
    })
    const values = formFromComponent(stored, 60)
    expect(values.downAlerts).toEqual({ mode: 'chosen', ids: ['principal_a'] })
    expect(values.upAlerts).toEqual({ mode: 'off', ids: [] })
    expect(formFromComponent(component('b'), 60).downAlerts).toEqual({ mode: 'everyone', ids: [] })

    // Unchanged: nothing sent. Changed: the stored shape (null, [] or the list).
    const same = toSavePayload(values, stored, 60).monitor
    expect(same.downAlertRecipients).toBeUndefined()
    expect(same.upAlertRecipients).toBeUndefined()
    const changed = toSavePayload(
      {
        ...values,
        downAlerts: { mode: 'everyone', ids: ['principal_a'] },
        upAlerts: { mode: 'chosen', ids: ['principal_b'] },
      },
      stored,
      60
    ).monitor
    expect(changed.downAlertRecipients).toBeNull()
    expect(changed.upAlertRecipients).toEqual(['principal_b'])
  })

  it('sends no recipients for a new monitor left on everyone, and none for Manual', () => {
    const fresh = { ...emptyMonitorForm(60), name: 'A', url: 'https://example.com' }
    expect(toSavePayload(fresh, null, 60).monitor).not.toHaveProperty('downAlertRecipients')
    const off = { ...fresh, downAlerts: { mode: 'off' as const, ids: [] } }
    expect(toSavePayload(off, null, 60).monitor.downAlertRecipients).toEqual([])
    const manual = { ...off, type: 'manual' as const }
    expect(toSavePayload(manual, null, 60).monitor).not.toHaveProperty('downAlertRecipients')
  })

  it('asks for a teammate when alerts go to chosen teammates', () => {
    const values = {
      ...emptyMonitorForm(60),
      name: 'A',
      url: 'https://example.com',
      upAlerts: { mode: 'chosen' as const, ids: [] },
    }
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'upAlerts', code: 'required' }])
    expect(validateMonitorForm({ ...values, type: 'manual' }, 60)).toEqual([])
  })
})

describe('the monitor form for Port and DNS', () => {
  const port = { ...emptyMonitorForm(60), type: 'port' as const, name: 'Database' }
  const dns = { ...emptyMonitorForm(60), type: 'dns' as const, name: 'Mail DNS' }

  it('asks for a host and a port, not a URL', () => {
    expect(validateMonitorForm(port, 60).map((e) => `${e.field}:${e.code}`)).toEqual([
      'host:required',
      'port:invalid',
    ])
    expect(
      validateMonitorForm({ ...port, host: 'https://db.example.com', port: '70000' }, 60).map(
        (e) => `${e.field}:${e.code}`
      )
    ).toEqual(['host:invalid', 'port:invalid'])
    expect(validateMonitorForm({ ...port, host: 'db.example.com', port: '5432' }, 60)).toEqual([])
    expect(validateMonitorForm({ ...port, host: '203.0.113.10', port: '22' }, 60)).toEqual([])
  })

  it('asks for a name, a DNS server address, and a value to match when one is chosen', () => {
    expect(validateMonitorForm(dns, 60).map((e) => `${e.field}:${e.code}`)).toEqual([
      'host:required',
    ])
    expect(
      validateMonitorForm(
        { ...dns, host: 'example.com', resolver: 'dns.example.com', answerMode: 'equals' },
        60
      ).map((e) => `${e.field}:${e.code}`)
    ).toEqual(['resolver:invalid', 'answerValue:required'])
  })

  it('distinguishes DNS names from IP addresses and validates both IPv6 formats', () => {
    for (const host of ['203.0.113.10', '203.0.113.10.', '[2001:db8::2]', '2001:db8::2']) {
      expect(validateMonitorForm({ ...dns, host }, 60)).toEqual([{ field: 'host', code: 'domain' }])
      expect(testInputFromForm({ ...dns, host })).toBeNull()
    }
    for (const ip of ['2001:db8::2', '[2001:db8::2]']) {
      expect(testInputFromForm({ ...dns, host: 'example.com', resolver: ip })).toMatchObject({
        resolver: ip,
      })
      expect(testInputFromForm({ ...port, host: ip, port: '443' })).toMatchObject({ host: ip })
    }
    for (const invalid of ['999.0.1.0', '2001:::2', '[2001:db8::2']) {
      expect(testInputFromForm({ ...port, host: invalid, port: '443' })).toBeNull()
    }
  })

  it('sends a Port check with TLS and the certificate warning, and no headers', () => {
    const payload = toSavePayload(
      { ...port, host: 'mail.example.com', port: '994', tls: true, secretHeadersTouched: true },
      null,
      60
    )
    expect(payload.monitor.checkType).toBe('port')
    expect(payload.monitor.check).toEqual({
      host: 'mail.example.com',
      port: 994,
      tls: true,
      certExpiryWarnDays: [14, 3],
    })
    expect(payload.monitor.secretHeaders).toBeUndefined()
    const plain = toSavePayload({ ...port, host: 'db.example.com', port: '5432' }, null, 60)
    expect(plain.monitor.check).toEqual({ host: 'db.example.com', port: 5432 })
  })

  it('sends a DNS check with its server and expected answer', () => {
    const payload = toSavePayload(
      {
        ...dns,
        host: 'example.com',
        recordType: 'MX',
        resolver: '203.0.113.53',
        answerMode: 'contains',
        answerValue: ' mail.example.com ',
      },
      null,
      60
    )
    expect(payload.monitor.check).toEqual({
      host: 'example.com',
      recordType: 'MX',
      resolver: '203.0.113.53',
      expectedAnswer: { mode: 'contains', value: 'mail.example.com' },
    })
  })

  it('reads a stored Port or DNS check back, and leaves an unchanged one out of an edit', () => {
    const storedPort = component('db', {
      checkType: 'port',
      checkConfig: {
        host: 'db.example.com',
        port: 5432,
        tls: true,
        certExpiryWarnDays: [14, 3],
        secretHeaderNames: [],
      },
    })
    const portValues = formFromComponent(storedPort, 60)
    expect(portValues).toMatchObject({
      type: 'port',
      host: 'db.example.com',
      port: '5432',
      tls: true,
    })
    expect(toSavePayload(portValues, storedPort, 60).monitor.check).toBeUndefined()

    const storedDns = component('dns', {
      checkType: 'dns',
      checkConfig: {
        host: 'example.com',
        recordType: 'TXT',
        expectedAnswer: { mode: 'equals', value: 'v=spf1 -all' },
        secretHeaderNames: [],
      },
    })
    const dnsValues = formFromComponent(storedDns, 60)
    expect(dnsValues).toMatchObject({
      type: 'dns',
      recordType: 'TXT',
      resolver: '',
      answerMode: 'equals',
      answerValue: 'v=spf1 -all',
    })
    expect(toSavePayload(dnsValues, storedDns, 60).monitor.check).toBeUndefined()
    expect(
      toSavePayload({ ...dnsValues, recordType: 'A' }, storedDns, 60).monitor.check
    ).toMatchObject({ recordType: 'A' })
  })

  it("builds Test now's input for the check, or nothing until it is filled in", () => {
    expect(testInputFromForm(port)).toBeNull()
    expect(testInputFromForm({ ...port, host: 'db.example.com', port: '5432' })).toEqual({
      type: 'port',
      host: 'db.example.com',
      port: 5432,
      tls: false,
      timeoutMs: 10_000,
    })
    expect(testInputFromForm({ ...dns, host: 'example.com', answerValue: 'x' })).toEqual({
      type: 'dns',
      host: 'example.com',
      recordType: 'A',
      resolver: null,
      expectedAnswer: null,
      timeoutMs: 10_000,
    })
  })

  it('finds a Port or DNS monitor by its host in the list search', () => {
    const list = buildMonitorList(
      {
        groups: [],
        ungrouped: [
          component('db', {
            checkType: 'port',
            checkConfig: { host: 'db.example.com', port: 5432, secretHeaderNames: [] },
          }),
          component('api'),
        ],
      },
      [],
      'db.example'
    )
    expect(list.sections.flatMap((s) => names(s.rows))).toEqual(['db'])
  })
})

describe('Inbound alert monitors on the form', () => {
  const inboundForm = () => ({ ...emptyMonitorForm(60), type: 'inbound' as const, name: 'Alerts' })

  it('starts from the status: up/down shape and saves its mapping with no interval', () => {
    const payload = toSavePayload(inboundForm(), null, 60)
    expect(payload.monitor).toMatchObject({
      checkType: 'inbound',
      inbound: {
        statePath: 'status',
        downValues: ['down'],
        upValues: ['up'],
        messagePath: 'message',
      },
    })
    expect(payload.monitor.intervalSeconds).toBeUndefined()
    expect(payload.monitor.check).toBeUndefined()
    expect(payload.monitor.signingSecret).toBeUndefined()
  })

  it('reads comma-separated values, each once, and refuses a value on both sides', () => {
    const values = inboundForm()
    values.inbound = { ...values.inbound, downValues: 'down, Critical, down', upValues: 'ok' }
    expect(inboundMappingFromForm(values.inbound).downValues).toEqual(['down', 'Critical'])
    values.inbound.upValues = 'critical'
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundValues', code: 'overlap' }])
    values.inbound.upValues = ''
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundValues', code: 'required' }])
    values.inbound.upValues = 'x'.repeat(101)
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundValues', code: 'limit' }])
    values.inbound.upValues = Array.from({ length: 11 }, (_, i) => i).join(',')
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundValues', code: 'limit' }])
  })

  it('keeps API values with commas and refuses malformed signing header names', () => {
    const stored = component('webhook', {
      checkType: 'inbound',
      checkConfig: null,
      inboundAlert: {
        statePath: 'state',
        downValues: ['error,critical'],
        upValues: ['ok'],
        hasSigningSecret: true,
        signatureHeader: 'X-Signature',
      },
    })
    const values = formFromComponent(stored, 60)
    expect(
      toSavePayload({ ...values, name: 'Billing' }, stored, 60).monitor.inbound
    ).toBeUndefined()
    expect(inboundMappingFromForm(values.inbound).downValues).toEqual(['error,critical'])
    values.inbound.signatureHeader = 'Not a header'
    expect(validateMonitorForm(values, 60, stored)).toContainEqual({
      field: 'inboundSignatureHeader',
      code: 'required',
    })
  })

  it('needs a secret to sign, keeps a stored one, and sends a new one only when typed', () => {
    const values = inboundForm()
    values.inbound = { ...values.inbound, signed: true }
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundSecret', code: 'required' }])
    values.inbound.signingSecret = 'short'
    expect(validateMonitorForm(values, 60)).toEqual([{ field: 'inboundSecret', code: 'too_short' }])
    values.inbound.signingSecret = 'acme-shared-secret-1234'
    expect(toSavePayload(values, null, 60).monitor).toMatchObject({
      signingSecret: 'acme-shared-secret-1234',
      inbound: { signatureHeader: 'X-Signature' },
    })

    const stored = component('alerts', {
      checkType: 'inbound',
      checkConfig: null,
      intervalSeconds: null,
      inboundAlert: {
        statePath: 'state',
        downValues: ['alerting'],
        upValues: ['ok'],
        signatureHeader: 'X-Signature',
        hasSigningSecret: true,
      },
    })
    const edit = formFromComponent(stored, 60)
    expect(edit.inbound).toMatchObject({ signed: true, hasStoredSecret: true, signingSecret: '' })
    expect(validateMonitorForm(edit, 60)).toEqual([])
    // Nothing changed: no mapping and no secret are sent.
    const unchanged = toSavePayload(edit, stored, 60).monitor
    expect(unchanged.inbound).toBeUndefined()
    expect(unchanged.signingSecret).toBeUndefined()
    const off = toSavePayload({ ...edit, inbound: { ...edit.inbound, signed: false } }, stored, 60)
    expect(off.monitor.inbound).toEqual({
      statePath: 'state',
      downValues: ['alerting'],
      upValues: ['ok'],
    })
  })
})

describe('the signed timestamp of an Inbound alert monitor', () => {
  it('reads and writes it with the signature, and drops it when signing is off', async () => {
    const { inboundFormFrom: from, inboundMappingFromForm: to } = await import('../monitor-model')
    const values = from({
      statePath: 'status',
      downValues: ['down'],
      upValues: ['up'],
      signatureHeader: 'X-Acme-Signature',
      timestampHeader: 'X-Acme-Timestamp',
    })
    expect(values).toMatchObject({ timestamped: true, timestampHeader: 'X-Acme-Timestamp' })
    expect(to(values)).toMatchObject({
      signatureHeader: 'X-Acme-Signature',
      timestampHeader: 'X-Acme-Timestamp',
    })
    expect(to({ ...values, signed: false }).timestampHeader).toBeUndefined()
    expect(to({ ...values, timestamped: false }).timestampHeader).toBeUndefined()
  })
})
