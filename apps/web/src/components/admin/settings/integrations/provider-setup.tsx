/**
 * A provider's not-connected copy in the teammate's language: the setup
 * card's title, description and steps, and the line under the page title.
 * Each provider words its own (`integrations/<provider>/ui/<provider>-setup`);
 * the sentences several providers share live here. A step marks what a
 * teammate clicks or types with `<b>` and code with `<code>`.
 */
import type { ReactNode } from 'react'
import { FormattedMessage, type IntlShape, type MessageDescriptor } from 'react-intl'

type RichValue = string | ((chunks: ReactNode[]) => ReactNode)

export interface ProviderSetup {
  /** The setup card's title. */
  title: MessageDescriptor
  /** The setup card's description. */
  description: MessageDescriptor
  /** The page's line under the title, the catalogue's description in words. */
  summary: MessageDescriptor
  steps: MessageDescriptor[]
  /** Extra rich values a step uses, such as a link. */
  values?: Record<string, RichValue>
}

export const SETUP_WORDS = {
  chooseTaskEvents: {
    id: 'admin.integrationProviders.setup.chooseTaskEvents',
    defaultMessage:
      'Choose which events trigger task creation. You can change these settings at any time.',
  },
  chooseIssueEvents: {
    id: 'admin.integrationProviders.setup.chooseIssueEvents',
    defaultMessage:
      'Choose which events trigger issue creation. You can change these settings at any time.',
  },
  chooseNotificationEvents: {
    id: 'admin.integrationProviders.setup.chooseNotificationEvents',
    defaultMessage:
      'Choose which events trigger notifications. You can enable or disable individual event types at any time.',
  },
  lookupByEmail: {
    id: 'admin.integrationProviders.setup.lookupByEmail',
    defaultMessage: 'Customer details are looked up by email when you open customer context.',
  },
  openContext: {
    id: 'admin.integrationProviders.setup.openContext',
    defaultMessage: 'Open customer context to look up the customer’s {name} profile by email.',
  },
} satisfies Record<string, MessageDescriptor>

const RICH: Record<string, RichValue> = {
  b: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
  code: (chunks) => <code className="text-xs">{chunks}</code>,
}

/** The setup card's words for a provider. `name` fills a shared sentence. */
export function setupCopy(
  intl: IntlShape,
  setup: ProviderSetup,
  name: string
): { title: string; description: string; steps: ReactNode[] } {
  return {
    title: intl.formatMessage(setup.title),
    description: intl.formatMessage(setup.description),
    steps: setup.steps.map((step) => (
      <p key={step.id}>
        <FormattedMessage {...step} values={{ ...RICH, ...setup.values, name }} />
      </p>
    )),
  }
}
