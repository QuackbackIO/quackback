import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { roadmapBucketLabel } from '../roadmap-labels'

const english = createIntl({ locale: 'en', messages: {} })
const german = createIntl({ locale: 'de', messages: de })

describe('roadmapBucketLabel', () => {
  it('reads as before in English', () => {
    expect(roadmapBucketLabel({ id: '2026-10', label: 'Oct 2026', noEta: false }, english)).toBe(
      'Oct 2026'
    )
    expect(roadmapBucketLabel({ id: '2026-Q4', label: 'Q4 2026', noEta: false }, english)).toBe(
      'Q4 2026'
    )
    expect(roadmapBucketLabel({ id: '2026-H2', label: 'H2 2026', noEta: false }, english)).toBe(
      'H2 2026'
    )
    expect(roadmapBucketLabel({ id: 'no-eta', label: 'No ETA', noEta: true }, english)).toBe(
      'No ETA'
    )
  })

  it('words a month and the no-ETA column in the page language', () => {
    expect(roadmapBucketLabel({ id: '2026-10', label: 'Oct 2026', noEta: false }, german)).toBe(
      'Okt. 2026'
    )
    expect(roadmapBucketLabel({ id: 'no-eta', label: 'No ETA', noEta: true }, german)).toBe(
      de['admin.roadmap.bucket.noEta']
    )
  })

  it('keeps the label of an id it does not know', () => {
    expect(roadmapBucketLabel({ id: 'later', label: 'Later', noEta: false }, german)).toBe('Later')
  })
})
