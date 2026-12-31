/**
 * Each module's name and summary on Settings > General, in the teammate's
 * language. The English matches PRODUCT_DEFINITIONS, which keeps the server's
 * own copy for the admin home and notices; a test keeps the two in step.
 */
import { defineMessages, type MessageDescriptor } from 'react-intl'
import type { ProductId } from '@/lib/shared/types'

/** Each module's name and summary, worded in the teammate's language. */
export const PRODUCT_WORDS = {
  feedback: defineMessages({
    label: {
      id: 'admin.settings.workspace.general.product.feedback.label',
      defaultMessage: 'Feedback & Roadmaps',
    },
    description: {
      id: 'admin.settings.workspace.general.product.feedback.description',
      defaultMessage: 'Collect ideas, votes, and comments from customers and share your roadmap.',
    },
  }),
  support: defineMessages({
    label: {
      id: 'admin.settings.workspace.general.product.support.label',
      defaultMessage: 'Support',
    },
    description: {
      id: 'admin.settings.workspace.general.product.support.description',
      defaultMessage: 'Manage customer conversations and tickets together in a shared inbox.',
    },
  }),
  helpCenter: defineMessages({
    label: {
      id: 'admin.settings.workspace.general.product.helpCenter.label',
      defaultMessage: 'Help Center',
    },
    description: {
      id: 'admin.settings.workspace.general.product.helpCenter.description',
      defaultMessage: 'Publish searchable help articles so customers can find answers themselves.',
    },
  }),
  changelog: defineMessages({
    label: {
      id: 'admin.settings.workspace.general.product.changelog.label',
      defaultMessage: 'Changelog',
    },
    description: {
      id: 'admin.settings.workspace.general.product.changelog.description',
      defaultMessage: 'Publish product updates and keep customers informed about what you ship.',
    },
  }),
  status: defineMessages({
    label: {
      id: 'admin.settings.workspace.general.product.status.label',
      defaultMessage: 'Status',
    },
    description: {
      id: 'admin.settings.workspace.general.product.status.description',
      defaultMessage:
        'Publish a status page with live service status, incidents, maintenance, and uptime history.',
    },
  }),
} satisfies Record<ProductId, Record<'label' | 'description', MessageDescriptor>>
