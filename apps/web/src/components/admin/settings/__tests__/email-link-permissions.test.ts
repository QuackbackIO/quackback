import { describe, expect, it } from 'vitest'
import { EMAIL_LINK_PERMISSIONS } from '@/components/admin/settings/settings-card'
import { EMAIL_PAGE_PERMISSIONS } from '@/lib/shared/email-sending-permissions'

describe('the All emails link', () => {
  it('shows to exactly the permissions that open Settings > Email', () => {
    expect([...EMAIL_LINK_PERMISSIONS].sort()).toEqual([...EMAIL_PAGE_PERMISSIONS].sort())
  })
})
