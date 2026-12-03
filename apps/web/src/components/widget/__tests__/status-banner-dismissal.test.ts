// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { installInMemoryLocalStorage } from '@/test/local-storage'
import {
  dismissStatusBannerItem,
  readStatusBannerDismissals,
  undismissedStatusItems,
} from '../status-banner-dismissal'

const critical = { id: 'critical', updatedAt: '2026-12-01T09:51:00.000Z' }
const major = { id: 'major', updatedAt: '2026-12-01T09:40:00.000Z' }
const minor = { id: 'minor', updatedAt: '2026-12-01T09:30:00.000Z' }

installInMemoryLocalStorage()
beforeEach(() => window.localStorage.clear())

const visible = (items: { id: string; updatedAt: string }[], scope = 'anonymous') =>
  undismissedStatusItems(items, readStatusBannerDismissals(scope)).map((item) => item.id)

describe('status banner dismissal', () => {
  it('shows every item until one is dismissed', () => {
    expect(visible([critical, major, minor])).toEqual(['critical', 'major', 'minor'])
  })

  it('after dismissing the lead, leads with the next item and counts the rest', () => {
    dismissStatusBannerItem('anonymous', critical, [critical, major, minor])
    expect(visible([critical, major, minor])).toEqual(['major', 'minor'])
  })

  it('brings an item back when it gets a new update', () => {
    dismissStatusBannerItem('anonymous', critical, [critical, major])
    const updated = { ...critical, updatedAt: '2026-12-01T10:05:00.000Z' }
    expect(visible([updated, major])).toEqual(['critical', 'major'])
  })

  it('keeps the other dismissals when one item gets a new update', () => {
    dismissStatusBannerItem('anonymous', critical, [critical, major])
    dismissStatusBannerItem('anonymous', major, [critical, major])
    const updatedMajor = { ...major, updatedAt: '2026-12-01T10:05:00.000Z' }
    expect(visible([critical, updatedMajor])).toEqual(['major'])
  })

  it('forgets dismissals of items no longer active as they stood', () => {
    dismissStatusBannerItem('anonymous', critical, [critical, major])
    // The critical incident resolved; dismissing the major one prunes it.
    dismissStatusBannerItem('anonymous', major, [major])
    expect([...readStatusBannerDismissals('anonymous')]).toEqual([`major@${major.updatedAt}`])
  })

  it('keeps each visitor in the browser apart', () => {
    dismissStatusBannerItem('principal_a', critical, [critical])
    expect(visible([critical], 'principal_a')).toEqual([])
    expect(visible([critical], 'principal_b')).toEqual(['critical'])
  })

  it('reads a corrupt marker as no dismissals', () => {
    window.localStorage.setItem('quackback:status-banner-dismissed:anonymous', '{not json')
    expect(visible([critical])).toEqual(['critical'])
  })
})
