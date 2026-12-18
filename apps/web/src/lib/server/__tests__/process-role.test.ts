import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetRoleWarningForTests,
  assertProcessRoleConfigured,
  getProcessRole,
  InvalidProcessRole,
  isMigratorRole,
  isRemoteProber,
  shouldRunProber,
  shouldRunWorkers,
  shouldWatchProberCoverage,
  __resetProberWarningForTests,
} from '../process-role'

describe('getProcessRole', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    __resetRoleWarningForTests()
  })

  it('defaults to all when QUACKBACK_ROLE is unset', () => {
    vi.stubEnv('QUACKBACK_ROLE', undefined)
    expect(getProcessRole()).toBe('all')
    expect(shouldRunWorkers()).toBe(true)
  })

  it('returns all for QUACKBACK_ROLE=all', () => {
    vi.stubEnv('QUACKBACK_ROLE', 'all')
    expect(getProcessRole()).toBe('all')
    expect(shouldRunWorkers()).toBe(true)
  })

  it('returns worker for QUACKBACK_ROLE=worker', () => {
    vi.stubEnv('QUACKBACK_ROLE', 'worker')
    expect(getProcessRole()).toBe('worker')
    expect(shouldRunWorkers()).toBe(true)
  })

  it('returns web for QUACKBACK_ROLE=web', () => {
    vi.stubEnv('QUACKBACK_ROLE', 'web')
    expect(getProcessRole()).toBe('web')
    expect(shouldRunWorkers()).toBe(false)
  })

  it('returns migrator for QUACKBACK_ROLE=migrator, and starts NO workers', () => {
    // The reason `shouldRunWorkers` is an allowlist and not `!== 'web'`: the
    // negative form answers "true" for every role added after it, so this role
    // would have quietly booted the job worker's fifteen queues and six sweepers
    // alongside a fleet migration.
    vi.stubEnv('QUACKBACK_ROLE', 'migrator')
    expect(getProcessRole()).toBe('migrator')
    expect(shouldRunWorkers()).toBe(false)
    expect(isMigratorRole()).toBe(true)
  })

  it('is not the migrator under any other role', () => {
    for (const role of ['web', 'worker', 'all', 'banana']) {
      vi.stubEnv('QUACKBACK_ROLE', role)
      expect(isMigratorRole()).toBe(false)
    }
  })

  // The measured failure: `banana`, `MIGRATOR`, `Migrator` and `'migrator '`
  // all returned 'all' and booted the job worker AND the sweepers. The
  // allowlist was over the ProcessRole union rather than over the
  // environment string, so a case typo missed every comparison and fell through
  // to a default that starts everything.
  // 'all ' and ' ' are deliberately NOT here: they trim to 'all' and to unset
  // respectively, which are both legitimate. Including them was my own bad
  // fixture and the suite caught it.
  it.each(['banana', 'MIGRATOR', 'Migrator', 'WEB', 'Worker', 'al l', 'web,worker'])(
    'fails CLOSED for QUACKBACK_ROLE=%j — never to the everything-role',
    (raw) => {
      vi.stubEnv('QUACKBACK_ROLE', raw)
      expect(getProcessRole()).not.toBe('all')
      expect(getProcessRole()).not.toBe('worker')
      expect(shouldRunWorkers()).toBe(false)
      expect(isMigratorRole()).toBe(false)
    }
  )

  it('trims whitespace, because a trailing space is a YAML artefact not an intent', () => {
    vi.stubEnv('QUACKBACK_ROLE', 'migrator ')
    expect(getProcessRole()).toBe('migrator')
    vi.stubEnv('QUACKBACK_ROLE', '  worker')
    expect(getProcessRole()).toBe('worker')
  })

  it('treats an empty value as unset, not as invalid', () => {
    vi.stubEnv('QUACKBACK_ROLE', '')
    expect(getProcessRole()).toBe('all')
    expect(() =>
      assertProcessRoleConfigured({ QUACKBACK_ROLE: '' } as NodeJS.ProcessEnv)
    ).not.toThrow()
  })
})

describe('assertProcessRoleConfigured', () => {
  it('refuses to boot on an unrecognised role', () => {
    for (const raw of ['banana', 'MIGRATOR', 'Migrator']) {
      expect(() =>
        assertProcessRoleConfigured({ QUACKBACK_ROLE: raw } as NodeJS.ProcessEnv)
      ).toThrow(InvalidProcessRole)
    }
  })

  it('accepts every documented role, and an unset one', () => {
    for (const raw of ['web', 'worker', 'all', 'migrator', 'prober', undefined]) {
      expect(() =>
        assertProcessRoleConfigured({ QUACKBACK_ROLE: raw } as NodeJS.ProcessEnv)
      ).not.toThrow()
    }
  })
})

describe('the prober role', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    __resetRoleWarningForTests()
    __resetProberWarningForTests()
  })

  it('runs the prober and no job loops or sweepers', () => {
    vi.stubEnv('QUACKBACK_ROLE', 'prober')
    expect(getProcessRole()).toBe('prober')
    expect(shouldRunWorkers()).toBe(false)
    expect(shouldRunProber()).toBe(true)
    expect(isMigratorRole()).toBe(false)
  })

  it.each([
    // role, QUACKBACK_PROBER, runs the prober
    ['prober', undefined, true],
    ['all', undefined, true],
    [undefined, undefined, true],
    ['worker', undefined, false],
    ['web', undefined, false],
    ['migrator', undefined, false],
    ['worker', 'on', true],
    ['web', 'on', false],
    ['migrator', 'on', false],
    ['prober', 'off', false],
    ['all', 'off', false],
    ['worker', 'off', false],
    ['all', 'auto', true],
    ['worker', 'auto', false],
    // A typo reads as auto: monitoring keeps running on a single container,
    // and a worker does not start a second prober.
    ['all', 'yes', true],
    ['worker', 'ON', false],
    // An unrecognised role starts nothing, the prober included.
    ['banana', 'on', false],
  ] as const)(
    'QUACKBACK_ROLE=%s QUACKBACK_PROBER=%s runs the prober: %s',
    (role, setting, runs) => {
      vi.stubEnv('QUACKBACK_ROLE', role)
      vi.stubEnv('QUACKBACK_PROBER', setting)
      expect(shouldRunProber()).toBe(runs)
    }
  )
})

describe('watching for monitors that no process checks', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    __resetRoleWarningForTests()
    __resetProberWarningForTests()
  })

  // A worker on `auto` is the documented web + worker split: it runs no checks,
  // so it is the process that has to say when nothing else does either.
  it.each([
    // role, QUACKBACK_PROBER, pooled, watches
    ['worker', undefined, false, true],
    ['worker', 'auto', false, true],
    ['worker', 'typo', false, true],
    // It checks itself.
    ['worker', 'on', false, false],
    ['all', undefined, false, false],
    [undefined, undefined, false, false],
    ['prober', undefined, false, false],
    // Checks were turned off on purpose.
    ['worker', 'off', false, false],
    // Runs no sweeps at all.
    ['web', undefined, false, false],
    ['migrator', undefined, false, false],
    // Pooled deployments run their probers as their own service.
    ['worker', undefined, true, false],
  ] as const)(
    'QUACKBACK_ROLE=%s QUACKBACK_PROBER=%s pooled=%s watches: %s',
    (role, setting, pooled, watches) => {
      vi.stubEnv('QUACKBACK_ROLE', role)
      vi.stubEnv('QUACKBACK_PROBER', setting)
      expect(shouldWatchProberCoverage(pooled)).toBe(watches)
    }
  )
})

describe('a prober in another place', () => {
  const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv
  const API = 'https://feedback.example.com'

  it('is a prober role with QUACKBACK_PROBER_API_URL', () => {
    expect(isRemoteProber(env({ QUACKBACK_ROLE: 'prober', QUACKBACK_PROBER_API_URL: API }))).toBe(
      true
    )
    expect(isRemoteProber(env({ QUACKBACK_ROLE: 'prober' }))).toBe(false)
    expect(isRemoteProber(env({ QUACKBACK_ROLE: 'all', QUACKBACK_PROBER_API_URL: API }))).toBe(
      false
    )
  })

  it('refuses to boot with the API URL on any other role, or without a key', () => {
    expect(() =>
      assertProcessRoleConfigured(env({ QUACKBACK_ROLE: 'worker', QUACKBACK_PROBER_API_URL: API }))
    ).toThrow(/set QUACKBACK_ROLE=prober/)
    expect(() => assertProcessRoleConfigured(env({ QUACKBACK_PROBER_API_URL: API }))).toThrow(
      /QUACKBACK_ROLE=prober/
    )
    expect(() =>
      assertProcessRoleConfigured(env({ QUACKBACK_ROLE: 'prober', QUACKBACK_PROBER_API_URL: API }))
    ).toThrow(/without QUACKBACK_PROBER_KEY/)
    expect(() =>
      assertProcessRoleConfigured(
        env({ QUACKBACK_ROLE: 'prober', QUACKBACK_PROBER_API_URL: API, QUACKBACK_PROBER_KEY: 'k' })
      )
    ).not.toThrow()
  })
})
