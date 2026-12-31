import type { MessageDescriptor } from 'react-intl'

/** The builder's save and go-live notices. */
export const BUILDER_TOAST_MESSAGES = {
  statusFailed: {
    id: 'admin.automation.builder.live.statusFailed',
    defaultMessage: 'Could not update status',
  },
  invalid: {
    id: 'admin.automation.builder.save.invalid',
    defaultMessage: 'The workflow could not be saved: {error}',
  },
  failed: {
    id: 'admin.automation.builder.save.failed',
    defaultMessage: 'The workflow could not be saved. Try again.',
  },
  fixIssues: {
    id: 'admin.automation.builder.live.fixIssues',
    defaultMessage:
      '{count, plural, one {Fix # issue before going live} other {Fix # issues before going live}}',
  },
  saveFirst: {
    id: 'admin.automation.builder.live.saveFirst',
    defaultMessage: 'Save your changes before going live',
  },
} satisfies Record<string, MessageDescriptor>
