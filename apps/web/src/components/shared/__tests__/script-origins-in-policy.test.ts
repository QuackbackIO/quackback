// @vitest-environment node
/**
 * Every script the app's own code loads from another origin is named in the
 * report-only document policy, so loading it is never reported.
 */
import { describe, it, expect } from 'vitest'
import { INSTANCE_URL } from '@/components/shared/cloud-quackback-widget'
import { ZAF_SDK_URL } from '@/components/integrations/zendesk/use-zaf-client'
import { APP_SCRIPT_ORIGINS } from '@/lib/server/security-headers'

describe('APP_SCRIPT_ORIGINS', () => {
  it('names the cloud widget and the Zendesk app framework', () => {
    expect(APP_SCRIPT_ORIGINS).toContain(new URL(INSTANCE_URL).origin)
    expect(APP_SCRIPT_ORIGINS).toContain(new URL(ZAF_SDK_URL).origin)
  })
})
