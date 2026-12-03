import { defineMessages, useIntl } from 'react-intl'
import type { TrainingSection } from '@/lib/shared/ai-training-sections'

/**
 * Each Training section's heading and its one line, shared by the section
 * and the placeholder the page shows while the libraries' chunk loads.
 */
export const TRAINING_SECTION_MESSAGES = {
  sources: defineMessages({
    title: { id: 'automation.training.sources.title', defaultMessage: 'Sources' },
    description: {
      id: 'automation.training.sources.description',
      defaultMessage: 'What each assistant reads.',
    },
  }),
  documents: defineMessages({
    title: { id: 'automation.training.documents.title', defaultMessage: 'Documents' },
    description: {
      id: 'automation.training.documents.description',
      defaultMessage: 'PDF and Word files.',
    },
  }),
  websites: defineMessages({
    title: { id: 'automation.training.websites.title', defaultMessage: 'Websites' },
    description: {
      id: 'automation.training.websites.description',
      defaultMessage: 'Public pages, synced every week.',
    },
  }),
  qa: defineMessages({
    title: { id: 'automation.training.qa.title', defaultMessage: 'Q&A' },
    description: {
      id: 'automation.training.qa.description',
      defaultMessage: 'Answers to common questions.',
    },
  }),
  guidance: defineMessages({
    title: { id: 'automation.training.guidance.title', defaultMessage: 'Guidance' },
    description: {
      id: 'automation.training.guidance.description',
      defaultMessage: 'What to do in specific situations.',
    },
  }),
} as const satisfies Record<
  TrainingSection,
  Record<'title' | 'description', { id: string; defaultMessage: string }>
>

/** A section's anchor, heading and line, as `SettingsCard` takes them. */
export interface TrainingSectionHead {
  id: TrainingSection
  title: string
  description: string
}

/**
 * The head of one section. The page hands the libraries theirs as a prop, so
 * their lazy chunk (which the inbox's Improve answer also loads) does not
 * share this module with the page's chunk.
 */
export function useTrainingSectionHead(section: TrainingSection): TrainingSectionHead {
  const intl = useIntl()
  const messages = TRAINING_SECTION_MESSAGES[section]
  return {
    id: section,
    title: intl.formatMessage(messages.title),
    description: intl.formatMessage(messages.description),
  }
}
